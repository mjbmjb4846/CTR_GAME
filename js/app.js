// Main application controller for CATA Roulette IV
import {
  uid, clamp, roundPoints, fmtPoints, fmtSigned, fmtClock,
  shuffle, pickRandom, escapeHtml, copyText, showToast, sanitizeHttpUrl
} from "./utils.js";
import {
  DECK_PRESETS, DEFAULT_DECK_ID, getDeckPreset, loadDeckConfig, fetchDeckPreset, saveCustomDeck,
  clearCustomDeck, buildCardMaps, buildShoePool, computeDeckStats
} from "./config.js";
import {
  pruneExpiredEffects, isNegativeEffect, isPendingEffect, isPersistentEffectType,
  sortEffectsChronologically, pushEffectChronological, createEffectRecord,
  createPendingActionRecord, parsePendingPayload, getEffectiveHandLimit,
  getPointMultiplierInfo, consumePointCardCharges, computeEffectiveDrawPick,
  consumeChallengePenaltyCharges, isNoPlayActive, isNoAddActive,
  findCurseShield, getCurseBonusPoints, getChallengeBonusPoints,
  getTagRewardPoints, findFirstBlankNextCard, describeEffect,
  formatEffectBadge, soonestTimerMs, getTakePenaltyPoints, getEffectPayoffCost
} from "./effects.js";
import {
  preloadCardTemplates, renderCardFrontSvg, renderCardBackSvg,
  getCategoryColor, getDefaultCategoryColor, formatDiscordMessage, formatCardNumber
} from "./cards.js";
import { encodeSaveState, decodeSaveState } from "./savecode.js";
import { createInitialState, loadState, saveState, loadPrefs, savePrefs } from "./storage.js";
import { PeekCarousel } from "./ui-carousel.js";

const app = {
  deck: null,
  presetId: DEFAULT_DECK_ID,
  isCustomDeck: false,
  cardMaps: null,
  state: null,
  prefs: null,
  activeView: "home",
  historyFilter: "all",
  drawInput: { draw: 3, pick: 1, isChallenge: true },
  drawSession: null,   // { cards, isChallenge, effectivePick, ignoreRoadblocks, roadblockQueue, roadblockBusy, deferredRoadblocks }
  handCarousel: null,
  drawCarousel: null,
  focusedHandIndex: 0,
  focusedDrawIndex: 0,
  tickTimer: null
};

const $ = (sel) => document.querySelector(sel);

function resolveCard(cardId) {
  const c = app.cardMaps.byId.get(cardId);
  if (c) return c;
  return {
    id: cardId,
    code: "?",
    category: "points",
    name: cardId || "Unknown Card",
    points: 0,
    text: "Card belongs to another deck. Discard or switch decks.",
    effect: { type: "none" }
  };
}

function isDarkMode() {
  return document.documentElement.dataset.theme === "dark";
}

function applyTheme(themePref) {
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const effective = themePref === "system" ? (prefersDark ? "dark" : "light") : themePref;
  document.documentElement.dataset.theme = effective;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", effective === "dark" ? "#140f1b" : "#4a2b72");
}

function applyMotionPref() {
  document.body.classList.toggle("reduce-motion", Boolean(app.prefs.reduceMotion));
}

function addHistory(action, { card = null, title = "", delta = 0, note = "", forceNote = false } = {}) {
  app.state.history.unshift({
    id: uid("h"),
    ts: Date.now(),
    action,
    cardId: card ? card.id : null,
    title: title || (card ? card.name : action),
    delta: roundPoints(delta, app.deck.rules.roundPointsTo),
    note: note || "",
    forceNote
  });
  if (app.state.history.length > 250) {
    app.state.history.length = 250;
  }
}

function recordLastPlayedCard(card) {
  if (!card) return;
  app.state.lastPlayedCard = {
    cardId: card.id,
    name: card.name,
    points: Number(card.points) || 0
  };
}

function commitState() {
  sortEffectsChronologically(app.state.effects);
  saveState(app.state);
  renderAll();
}

function drawOneFromShoe() {
  if (!app.state.shoe || app.state.shoe.length === 0) {
    app.state.shoe = shuffle(buildShoePool(app.deck));
    if (!app.state.shoe.length) return null;
    showToast("Deck reshuffled");
  }
  const cardId = app.state.shoe.pop();
  const card = app.cardMaps.byId.get(cardId);
  if (!card) return drawOneFromShoe();
  return card;
}

// =========================================================================
// Reusable Modal Sheet
// =========================================================================
let modalCloseHandler = null;

function openModal({ title, bodyEl, actions = [], onClose = null, locked = false }) {
  const backdrop = $("#modal-backdrop");
  $("#modal-title").textContent = title;
  const body = $("#modal-content");
  body.innerHTML = "";
  body.appendChild(bodyEl);

  const actWrap = $("#modal-actions");
  actWrap.innerHTML = "";
  actions.forEach((a) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${a.cls || "btn-ghost"}`;
    btn.textContent = a.label;
    if (a.disabled) btn.disabled = true;
    btn.addEventListener("click", () => a.onClick?.(closeModal));
    actWrap.appendChild(btn);
  });

  $("#modal-close-btn").classList.toggle("hidden", locked);
  backdrop.dataset.locked = locked ? "1" : "0";
  modalCloseHandler = onClose;
  backdrop.classList.add("is-open");
}

function closeModal() {
  const backdrop = $("#modal-backdrop");
  backdrop.classList.remove("is-open");
  const cb = modalCloseHandler;
  modalCloseHandler = null;
  if (cb) cb();
}

function showDiscordModal(card, extraNote = "", extras = null) {
  const msg = formatDiscordMessage(card, app.deck, extraNote);
  const body = document.createElement("div");

  const info = document.createElement("div");
  info.className = "muted";
  info.textContent = extras?.subtitle || "Copy and paste into Discord:";
  body.appendChild(info);

  const preview = document.createElement("div");
  preview.className = "discord-preview";
  preview.textContent = msg;
  body.appendChild(preview);

  openModal({
    title: card.name,
    bodyEl: body,
    onClose: extras?.onClose || null,
    actions: [
      { label: "Close", cls: "btn-ghost", onClick: (close) => close() },
      {
        label: "Copy for Discord",
        cls: "btn-primary",
        onClick: async () => {
          const ok = await copyText(msg);
          showToast(ok ? "Copied for Discord" : "Copy failed — select text manually", { danger: !ok });
        }
      }
    ]
  });
}

function showCardPickerModal({ title, subtitle, items, minSelect = 1, maxSelect = 1, confirmLabel = "Confirm", locked = false, onConfirm, onCancel = null }) {
  const selected = new Set();
  const body = document.createElement("div");

  if (subtitle) {
    const p = document.createElement("div");
    p.className = "muted";
    p.style.marginBottom = "10px";
    p.textContent = subtitle;
    body.appendChild(p);
  }

  const list = document.createElement("div");
  list.className = "choice-list";

  let confirmBtnRef = null;
  const syncBtns = () => {
    if (!confirmBtnRef) return;
    confirmBtnRef.disabled = selected.size < minSelect || selected.size > maxSelect;
    confirmBtnRef.textContent = maxSelect > 1 ? `${confirmLabel} (${selected.size}/${maxSelect})` : confirmLabel;
  };

  items.forEach((it) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "choice-item";
    btn.innerHTML = `
      <div>
        <div class="cname">${escapeHtml(it.label)}</div>
        ${it.sub ? `<div class="csub">${escapeHtml(it.sub)}</div>` : ""}
      </div>
      <div class="cpts">${escapeHtml(it.right || "")}</div>
    `;
    btn.addEventListener("click", () => {
      if (maxSelect === 1) {
        selected.clear();
        list.querySelectorAll(".choice-item").forEach((el) => el.classList.remove("is-selected"));
        selected.add(it.key);
        btn.classList.add("is-selected");
      } else {
        if (selected.has(it.key)) {
          selected.delete(it.key);
          btn.classList.remove("is-selected");
        } else if (selected.size < maxSelect) {
          selected.add(it.key);
          btn.classList.add("is-selected");
        }
      }
      syncBtns();
    });
    list.appendChild(btn);
  });

  body.appendChild(list);

  const actions = [];
  if (!locked) {
    actions.push({ label: "Cancel", cls: "btn-ghost", onClick: (close) => { close(); onCancel?.(); } });
  }
  actions.push({
    label: confirmLabel,
    cls: "btn-primary",
    disabled: minSelect > 0,
    onClick: (close) => {
      close();
      onConfirm(Array.from(selected));
    }
  });

  openModal({ title, bodyEl: body, actions, locked });
  const btns = $("#modal-actions").querySelectorAll("button");
  confirmBtnRef = btns[btns.length - 1];
  syncBtns();
}

function openAddReceivedCardModal(title, prompt, logNote, onAdded = null) {
  const body = document.createElement("div");
  const p = document.createElement("div");
  p.className = "muted";
  p.style.marginBottom = "8px";
  p.textContent = prompt;
  body.appendChild(p);

  const sel = document.createElement("select");
  sel.className = "select";
  const sorted = app.deck.cards
    .filter((c) => app.deck.categories[c.category]?.entersHand)
    .sort((a, b) => (a.code ?? 0) - (b.code ?? 0));
  sorted.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = `${formatCardNumber(c)} · [${app.deck.categories[c.category].shortLabel}] ${c.name} (${c.points} pts)`;
    sel.appendChild(opt);
  });
  body.appendChild(sel);

  openModal({
    title,
    bodyEl: body,
    actions: [
      { label: "Cancel", cls: "btn-ghost", onClick: (close) => close() },
      {
        label: "Add to Hand",
        cls: "btn-primary",
        onClick: (close) => {
          close();
          const c = app.cardMaps.byId.get(sel.value);
          if (!c) return;
          app.state.hand.push({ instanceId: uid("ci"), cardId: c.id, addedAt: Date.now() });
          addHistory("pick", { card: c, delta: 0, note: logNote, forceNote: true });
          app.focusedHandIndex = app.state.hand.length - 1;
          onAdded?.(c);
          commitState();
          showToast(`Added ${c.name} to hand`);
        }
      }
    ]
  });
}

// =========================================================================
// Card Element Builder
// =========================================================================
function buildCardElement(card, { faceDown = false, statusText = "", statusClass = "", shimmer = false, showBack = false } = {}) {
  const cat = app.deck.categories[card.category] || {};
  const frontArt = app.prefs.cardFrontArt || "default";
  const backArt = app.prefs.cardBackArt || "default";
  const customColors = app.prefs.categoryColors || {};
  const catColor = getCategoryColor(cat, isDarkMode(), customColors[card.category], frontArt, card.category);

  const frame = document.createElement("div");
  frame.className = "card-frame";
  if (faceDown) frame.classList.add("is-face-down");
  if (!showBack && !faceDown) frame.classList.add("is-static");
  if (shimmer) frame.classList.add("has-shimmer");
  frame.style.setProperty("--card-cat-color", catColor);

  const flip = document.createElement("div");
  flip.className = "card-flip";

  const front = document.createElement("div");
  front.className = "card-face card-face-front";
  front.appendChild(renderCardFrontSvg(card, app.deck, isDarkMode(), {
    frontArt,
    categoryColors: customColors
  }));
  flip.appendChild(front);

  if (showBack || faceDown) {
    const back = document.createElement("div");
    back.className = "card-face card-face-back";
    back.appendChild(renderCardBackSvg(backArt));
    flip.appendChild(back);
  }

  const shimmerEl = document.createElement("div");
  shimmerEl.className = "card-shimmer";

  const sheenEl = document.createElement("div");
  sheenEl.className = "card-sheen";

  const selAuraEl = document.createElement("div");
  selAuraEl.className = "card-selected-aura";
  selAuraEl.setAttribute("aria-hidden", "true");
  selAuraEl.innerHTML = `<svg viewBox="0 0 260 360" preserveAspectRatio="none"><rect class="sel-ring-base" x="3" y="3" width="254" height="354" rx="18" ry="18"/><rect class="sel-ring-mid" x="3" y="3" width="254" height="354" rx="18" ry="18"/><rect class="sel-ring-march" x="3" y="3" width="254" height="354" rx="18" ry="18"/></svg>`;

  const selCheckEl = document.createElement("div");
  selCheckEl.className = "card-selected-check";
  selCheckEl.setAttribute("aria-hidden", "true");
  selCheckEl.textContent = "✓";

  frame.appendChild(flip);
  frame.appendChild(sheenEl);
  frame.appendChild(shimmerEl);
  frame.appendChild(selAuraEl);
  frame.appendChild(selCheckEl);

  if (statusText) {
    const tag = document.createElement("div");
    tag.className = `card-status-tag ${statusClass}`.trim();
    tag.textContent = statusText;
    frame.appendChild(tag);
  }

  return frame;
}

// =========================================================================
// Effect Execution Helpers
// =========================================================================
function enforceHandLimitIfOver() {
  const limit = getEffectiveHandLimit(app.state, app.deck);
  const excess = app.state.hand.length - limit;
  if (excess <= 0) return;

  showCardPickerModal({
    title: "Hand Over Limit",
    subtitle: `Discard ${excess} card${excess === 1 ? "" : "s"} (0 pts claimed) to match your ${limit}-slot limit.`,
    locked: true,
    minSelect: excess,
    maxSelect: excess,
    confirmLabel: "Discard",
    items: app.state.hand.map((item) => {
      const c = resolveCard(item.cardId);
      const cat = app.deck.categories[c.category] || { label: c.category };
      return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${cat.label}`, right: `${c.points} pts` };
    }),
    onConfirm: (keys) => {
      const dropSet = new Set(keys);
      const droppedNames = [];
      app.state.hand = app.state.hand.filter((it) => {
        if (dropSet.has(it.instanceId)) {
          const c = resolveCard(it.cardId);
          addHistory("discard", { card: c, delta: 0, note: "Hand limit penalty" });
          droppedNames.push(c.name);
          return false;
        }
        return true;
      });
      commitState();
      showToast(`Discarded: ${droppedNames.join(", ")}`);
    }
  });
}

function claimDiscardPercent(cards, percent, roundMode = "step") {
  const step = app.deck.rules.roundPointsTo ?? 0.25;
  let total = 0;
  if (roundMode === "floor") {
    const rawSum = cards.reduce((acc, c) => acc + Math.max(0, Number(c.points) || 0), 0);
    total = Math.floor((rawSum * percent) / 100);
  } else {
    for (const c of cards) {
      total += roundPoints((Math.max(0, Number(c.points) || 0) * percent) / 100, step);
    }
  }
  if (app.deck.rules.applyMultiplierToDiscardClaims) {
    const mult = getPointMultiplierInfo(app.state, app.deck).factor;
    total = roundMode === "floor"
      ? Math.floor(total * mult)
      : roundPoints(total * mult, step);
  }
  return roundMode === "floor" ? Math.floor(total) : roundPoints(total, step);
}

function applyImmediateEffect(card, sourceAction = "roadblock", afterDone = null) {
  const ef = card.effect || { type: "none" };
  const now = Date.now();

  // Persistent timer / charge / passive effects
  const effRec = createEffectRecord(card, now);
  if (effRec) {
    pushEffectChronological(app.state, effRec);
    addHistory(sourceAction, { card, delta: 0, note: describeEffect(effRec, now) });
    commitState();
    showToast(`${card.name}: ${describeEffect(effRec, now)}`, {
      danger: sourceAction === "roadblock" || sourceAction === "curse_in"
    });
    if (ef.type === "hand_slot_time" && ef.delta < 0) {
      enforceHandLimitIfOver();
    }
    if (ef.type === "no_disembark_zone_time") {
      showDiscordModal(card, "Active for 60 minutes — announce your 1-mile zone in Discord.", { onClose: afterDone });
      return;
    }
    afterDone?.();
    return;
  }

  switch (ef.type) {
    case "hand_slot_perm": {
      app.state.permHandBonus = (app.state.permHandBonus || 0) + (ef.delta || 1);
      addHistory(sourceAction, { card, delta: 0, note: `Max hand size +${ef.delta || 1} permanently` });
      commitState();
      showToast(`${card.name}: Max hand size is now ${getEffectiveHandLimit(app.state, app.deck)}`);
      afterDone?.();
      return;
    }

    case "last_played_card_points": {
      const prev = app.state.lastPlayedCard;
      const gained = prev ? roundPoints(Math.max(0, prev.points), app.deck.rules.roundPointsTo) : 0;
      if (!prev) {
        addHistory(sourceAction, { card, delta: 0, note: "No previous played card" });
        commitState();
        showToast(`${card.name}: No previous played card recorded`);
      } else {
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        addHistory(sourceAction, { card, delta: gained, note: `Copied ${prev.name} (${fmtPoints(gained)} pts)` });
        recordLastPlayedCard(card);
        commitState();
        showToast(`${card.name}: +${fmtPoints(gained)} pts (from ${prev.name})`);
      }
      afterDone?.();
      return;
    }

    case "rank_bonus_points": {
      const opts = ef.options || [
        { label: "Fewest points", points: 12 },
        { label: "2nd-fewest points", points: 8 },
        { label: "Other", points: 4 }
      ];
      showCardPickerModal({
        title: card.name,
        subtitle: "Select your team's current standings:",
        locked: true,
        minSelect: 1,
        maxSelect: 1,
        confirmLabel: "Claim Points",
        items: opts.map((o, i) => ({ key: String(i), label: o.label, right: `+${o.points} pts` })),
        onConfirm: ([k]) => {
          const picked = opts[Number(k)];
          const gained = picked ? picked.points : 0;
          app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
          addHistory(sourceAction, { card, delta: gained, note: picked?.label || "" });
          commitState();
          showToast(`${card.name}: +${gained} pts`);
          afterDone?.();
        }
      });
      return;
    }

    case "steal_opponent": {
      const pendingKind = ef.mode === "choice" ? "steal_choice" : "steal_random";
      const rec = createPendingActionRecord(card, pendingKind, {
        mode: ef.mode,
        condition: ef.mode === "choice" ? "Choose 1 card from target team's hand" : "Receive 1 random card from target team's hand"
      }, now);
      pushEffectChronological(app.state, rec);
      addHistory(sourceAction, { card, delta: 0, note: "Pending opponent response (Effects tab)" });
      commitState();
      showDiscordModal(
        card,
        ef.mode === "choice"
          ? "Show your entire hand and play effect for a card of my choice (no effect). Replying with the card number."
          : "Send 1 random card from your hand and play effect on it (no effect). Reply with the card number.",
        { subtitle: "Saved as a Pending Effect until the other team responds:", onClose: afterDone }
      );
      return;
    }

    case "pending_conditional_draw": {
      const rec = createPendingActionRecord(card, "conditional_draw", {
        minutes: ef.minutes,
        draw: ef.draw,
        pick: ef.pick,
        ignoreRoadblocks: ef.ignoreRoadblocks,
        bonusPoints: ef.bonusPoints || 0,
        isTag: Boolean(ef.isTag),
        requireDiscordProof: Boolean(ef.requireDiscordProof),
        condition: ef.condition || card.text
      }, now);
      pushEffectChronological(app.state, rec);
      addHistory(sourceAction, { card, delta: 0, note: `Pending: ${ef.condition || card.name} (${ef.minutes} min)` });
      commitState();
      showToast(`${card.name} saved in Effects (${ef.minutes}m timer)`);
      if (ef.requireDiscordProof) {
        showDiscordModal(card, "Send proof in #card-plays, then claim from Effects.", { onClose: afterDone });
        return;
      }
      afterDone?.();
      return;
    }

    case "discard_random_claim": {
      if (!app.state.hand.length) {
        addHistory(sourceAction, { card, delta: 0, note: "Hand empty — nothing discarded" });
        commitState();
        showToast(`${card.name}: Hand empty, no effect`);
        afterDone?.();
        return;
      }
      const victim = pickRandom(app.state.hand);
      const vc = resolveCard(victim.cardId);
      const gained = claimDiscardPercent([vc], ef.percent, ef.roundMode || "step");
      app.state.hand = app.state.hand.filter((h) => h.instanceId !== victim.instanceId);
      app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
      addHistory(sourceAction, { card, delta: gained, note: `Dropped ${vc.name} (${ef.percent}%)` });
      commitState();
      showToast(`${card.name}: Dropped ${vc.name} (${fmtSigned(gained)} pts)`, { danger: true });
      afterDone?.();
      return;
    }

    case "discard_half_claim": {
      const dropCount = Math.floor(app.state.hand.length / 2);
      if (dropCount <= 0) {
        addHistory(sourceAction, { card, delta: 0, note: "Hand < 2 cards — nothing discarded" });
        commitState();
        showToast(`${card.name}: Nothing discarded`);
        afterDone?.();
        return;
      }
      if (sourceAction === "roadblock" && app.deck.rules.roadblockAutoDiscard) {
        const picked = shuffle(app.state.hand).slice(0, dropCount);
        const dropIds = new Set(picked.map((p) => p.instanceId));
        const droppedCards = picked.map((p) => resolveCard(p.cardId));
        const gained = claimDiscardPercent(droppedCards, ef.percent, ef.roundMode || "step");
        app.state.hand = app.state.hand.filter((h) => !dropIds.has(h.instanceId));
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        addHistory(sourceAction, {
          card,
          delta: gained,
          note: `Dropped ${droppedCards.map((c) => c.name).join(", ")} (${ef.percent}%${ef.roundMode === "floor" ? " floored" : ""})`
        });
        commitState();
        showToast(`${card.name}: Dropped ${dropCount} card${dropCount === 1 ? "" : "s"} (${fmtSigned(gained)} pts)`, { danger: true });
        afterDone?.();
        return;
      }

      showCardPickerModal({
        title: card.name,
        subtitle: `Discard ${dropCount} card${dropCount === 1 ? "" : "s"} and claim ${ef.percent}% of their point value${ef.roundMode === "floor" ? " (rounded down)" : ""}.`,
        locked: true,
        minSelect: dropCount,
        maxSelect: dropCount,
        confirmLabel: "Discard & Claim",
        items: app.state.hand.map((item) => {
          const c = resolveCard(item.cardId);
          const cat = app.deck.categories[c.category] || { label: c.category };
          return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${cat.label}`, right: `${c.points} pts` };
        }),
        onConfirm: (keys) => {
          const dropIds = new Set(keys);
          const droppedCards = app.state.hand.filter((h) => dropIds.has(h.instanceId)).map((h) => resolveCard(h.cardId));
          const gained = claimDiscardPercent(droppedCards, ef.percent, ef.roundMode || "step");
          app.state.hand = app.state.hand.filter((h) => !dropIds.has(h.instanceId));
          app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
          addHistory(sourceAction, {
            card,
            delta: gained,
            note: `Dropped ${droppedCards.map((c) => c.name).join(", ")} (${ef.percent}%)`
          });
          commitState();
          showToast(`${card.name}: Claimed ${fmtSigned(gained)} pts`);
          afterDone?.();
        }
      });
      return;
    }

    case "discard_choice_claim": {
      if (!app.state.hand.length) {
        addHistory(sourceAction, { card, delta: 0, note: ef.emptyDraw ? "Hand empty — bonus draw 1" : "Hand empty — nothing discarded" });
        commitState();
        if (ef.emptyDraw) {
          showToast(`${card.name}: Hand empty — drawing ${ef.emptyDraw} card`);
          setTimeout(() => startDrawSession(ef.emptyDraw, ef.emptyDraw, false), 150);
          return;
        }
        showToast(`${card.name}: Hand empty`);
        afterDone?.();
        return;
      }
      showCardPickerModal({
        title: card.name,
        subtitle: `Choose 1 card from your hand to discard and claim ${ef.percent}% of its point value.`,
        locked: false,
        minSelect: 1,
        maxSelect: 1,
        confirmLabel: "Discard & Claim",
        items: app.state.hand.map((item) => {
          const c = resolveCard(item.cardId);
          const cat = app.deck.categories[c.category] || { label: c.category };
          return {
            key: item.instanceId,
            label: c.name,
            sub: `${formatCardNumber(c)} · ${cat.label}`,
            right: `+${fmtPoints(claimDiscardPercent([c], ef.percent, ef.roundMode || "step"))} pts`
          };
        }),
        onConfirm: ([key]) => {
          const vc = resolveCard(app.state.hand.find((h) => h.instanceId === key)?.cardId);
          const gained = claimDiscardPercent([vc], ef.percent, ef.roundMode || "step");
          app.state.hand = app.state.hand.filter((h) => h.instanceId !== key);
          app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
          addHistory(sourceAction, { card, delta: gained, note: `Cashed out ${vc.name} (${ef.percent}%)` });
          commitState();
          showToast(`Claimed ${fmtSigned(gained)} pts from ${vc.name}`);
          afterDone?.();
        },
        onCancel: () => {
          addHistory(sourceAction, { card, delta: 0, note: "Skipped cash-out" });
          commitState();
          afterDone?.();
        }
      });
      return;
    }

    case "swap_opponent_random": {
      if (!app.state.hand.length) {
        addHistory(sourceAction, { card, delta: 0, note: "Hand empty — swap not possible" });
        commitState();
        showToast(`${card.name}: Hand is empty`);
        afterDone?.();
        return;
      }
      showCardPickerModal({
        title: card.name,
        subtitle: "Pick the card from your hand to swap with a random opponent card.",
        minSelect: 1,
        maxSelect: 1,
        confirmLabel: "Swap Card",
        items: app.state.hand.map((item) => {
          const c = resolveCard(item.cardId);
          const cat = app.deck.categories[c.category] || { label: c.category };
          return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${cat.label}`, right: `${c.points} pts` };
        }),
        onConfirm: ([key]) => {
          const vc = resolveCard(app.state.hand.find((h) => h.instanceId === key)?.cardId);
          app.state.hand = app.state.hand.filter((h) => h.instanceId !== key);
          const rec = createPendingActionRecord(card, "swap_random", { sentCardName: vc.name }, now);
          pushEffectChronological(app.state, rec);
          addHistory(sourceAction, { card, delta: 0, note: `Sent ${vc.name} — awaiting opponent card` });
          commitState();
          showDiscordModal(card, `Sending: ${formatCardNumber(vc)} ${vc.name} (${vc.points} pts) — reply with your random card number.`, {
            subtitle: "Saved as a Pending Effect until the other team responds:",
            onClose: afterDone
          });
        },
        onCancel: () => {
          addHistory(sourceAction, { card, delta: 0, note: "Swap cancelled" });
          commitState();
          afterDone?.();
        }
      });
      return;
    }

    default:
      addHistory(sourceAction, { card, delta: 0 });
      commitState();
      afterDone?.();
  }
}

// =========================================================================
// Incoming Curse Flow (Shields, Hazard Pay, Curse Deflect, Take Negative Pts)
// =========================================================================
function applyIncomingCurse(card) {
  if (!card) return;

  // Hazard Pay passive: gain +X pts whenever a curse is played against you
  const bonus = getCurseBonusPoints(app.state);
  if (bonus > 0) {
    app.state.points = roundPoints(app.state.points + bonus, app.deck.rules.roundPointsTo);
    addHistory("other", { title: "Hazard Pay Bonus", delta: bonus, note: `Curse played against team (${card.name})`, forceNote: true });
    showToast(`Hazard Pay: +${fmtPoints(bonus)} pts`);
  }

  const proceedAfterShieldCheck = () => {
    const canTakeNeg = Boolean(app.deck.rules.allowTakeNegativePoints);
    const deflectIdx = app.state.hand.findIndex((h) => app.cardMaps.byId.get(h.cardId)?.effect?.type === "curse_counter_discard");

    if (!canTakeNeg && deflectIdx === -1) {
      applyImmediateEffect(card, "curse_in");
      return;
    }

    const penPts = getTakePenaltyPoints(card);
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 8px;"><strong>${escapeHtml(formatCardNumber(card))} · ${escapeHtml(card.name)}</strong></p><div class="muted">${escapeHtml(card.text)}</div>`;
    if (app.deck.rules.allowPenaltyPayoff) {
      const pCost = getEffectPayoffCost({ sourceCardId: card.id }, app.cardMaps, app.deck);
      const p = document.createElement("div");
      p.className = "code-meta";
      p.style.marginTop = "8px";
      p.textContent = `Payoff later if active: ${fmtPoints(pCost)} pts`;
      body.appendChild(p);
    }

    const actions = [{ label: "Cancel", cls: "btn-ghost", onClick: (close) => close() }];
    if (deflectIdx !== -1) {
      const dCard = resolveCard(app.state.hand[deflectIdx].cardId);
      actions.push({
        label: `Use ${dCard.name}`,
        cls: "btn-secondary",
        onClick: (close) => {
          close();
          app.state.hand.splice(deflectIdx, 1);
          recordLastPlayedCard(dCard);
          addHistory("nullify", { card: dCard, delta: 0, note: `Deflected incoming ${card.name}` });
          commitState();
          showDiscordModal(dCard, `Countered curse: ${formatCardNumber(card)} ${card.name}`);
        }
      });
    }
    if (canTakeNeg) {
      actions.push({
        label: `Take ${fmtSigned(penPts)} pts`,
        cls: "btn-danger",
        onClick: (close) => {
          close();
          app.state.points = roundPoints(app.state.points + penPts, app.deck.rules.roundPointsTo);
          addHistory("curse_in", { card, delta: penPts, note: "Took negative points instead of curse" });
          commitState();
          showToast(`${card.name}: Took ${fmtSigned(penPts)} pts`, { danger: true });
        }
      });
    }
    actions.push({
      label: "Take Curse Effect",
      cls: "btn-primary",
      onClick: (close) => {
        close();
        applyImmediateEffect(card, "curse_in");
      }
    });

    openModal({ title: "Incoming Curse", bodyEl: body, actions });
  };

  // Check chronological shield (block_curses_time or block_next_curse)
  const shield = findCurseShield(app.state);
  if (shield) {
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 8px;"><strong>${escapeHtml(shield.name)}</strong> can block <strong>${escapeHtml(card.name)}</strong>.</p><div class="muted">${escapeHtml(describeEffect(shield))}</div>`;
    openModal({
      title: "Curse Blocked?",
      bodyEl: body,
      actions: [
        { label: "Ignore Shield", cls: "btn-ghost", onClick: (close) => { close(); proceedAfterShieldCheck(); } },
        {
          label: `Block with ${shield.name}`,
          cls: "btn-primary",
          onClick: (close) => {
            close();
            if (shield.type === "block_next_curse" && shield.charges != null) {
              shield.charges -= 1;
              if (shield.charges <= 0) {
                app.state.effects = app.state.effects.filter((e) => e.id !== shield.id);
              }
            }
            addHistory("nullify", { card, delta: 0, note: `Blocked by ${shield.name}` });
            commitState();
            showToast(`Blocked ${card.name} with ${shield.name}`);
          }
        }
      ]
    });
    return;
  }

  proceedAfterShieldCheck();
}

// =========================================================================
// Hand Actions: Redeem, Play, Copy Discord, Discard
// =========================================================================
function redeemHandCard(index) {
  const item = app.state.hand[index];
  if (!item) return;
  const card = resolveCard(item.cardId);
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const gained = roundPoints(card.points * mult.factor, app.deck.rules.roundPointsTo);

  app.state.hand.splice(index, 1);
  app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
  const chargesUsed = consumePointCardCharges(app.state);
  recordLastPlayedCard(card);

  const note = mult.factor !== 1 ? `Multiplier ${mult.label}${chargesUsed ? ` (${chargesUsed} charge used)` : ""}` : "";
  addHistory("redeem", { card, delta: gained, note });
  app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
  commitState();
  showToast(`Redeemed ${card.name} (${fmtSigned(gained)} pts)`);
}

function discardHandCard(index) {
  const item = app.state.hand[index];
  if (!item) return;
  const card = resolveCard(item.cardId);

  const snapshot = { item, index };
  app.state.hand.splice(index, 1);
  addHistory("discard", { card, delta: 0, note: "Manual discard" });
  app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
  commitState();

  showToast(`Discarded ${card.name}`, {
    duration: 5000,
    actionLabel: "Undo",
    onAction: () => {
      app.state.hand.splice(Math.min(snapshot.index, app.state.hand.length), 0, snapshot.item);
      app.state.history.shift();
      app.focusedHandIndex = Math.min(snapshot.index, app.state.hand.length - 1);
      commitState();
      showToast(`Restored ${card.name}`);
    }
  });
}

function playHandCard(index) {
  const item = app.state.hand[index];
  if (!item) return;
  const card = resolveCard(item.cardId);
  const cat = app.deck.categories[card.category] || {};
  if (!cat.playable) return;
  if (isNoPlayActive(app.state)) {
    showToast("Playing cards is currently blocked", { danger: true });
    return;
  }

  // Check Dead Ticket ("next card you play has no effect")
  const blank = findFirstBlankNextCard(app.state);
  if (blank) {
    blank.charges -= 1;
    if (blank.charges <= 0) {
      app.state.effects = app.state.effects.filter((e) => e.id !== blank.id);
    }
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    addHistory("discard", { card, delta: 0, note: `Negated by ${blank.name}` });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showToast(`${card.name} had no effect (${blank.name})`, { danger: true });
    return;
  }

  // CURSES MUST ALWAYS OPEN DISCORD SEND MODAL — NEVER HIT SELF!
  if (cat.target === "opponent" || card.category === "curse") {
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    addHistory("play", { card, delta: 0, note: "Sent to opponent via Discord" });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(card, "Send this curse to your target team.", {
      subtitle: "Curse removed from hand — send to opponent on Discord:"
    });
    return;
  }

  const ef = card.effect || { type: "none" };

  // Nullify 1
  if (ef.type === "nullify_one") {
    const negs = app.state.effects.filter((e) => isNegativeEffect(e));
    if (!negs.length) {
      showToast("No active curses or roadblocks to nullify");
      return;
    }
    showCardPickerModal({
      title: card.name,
      subtitle: "Choose one active negative effect to remove:",
      minSelect: 1,
      maxSelect: 1,
      confirmLabel: "Nullify",
      items: negs.map((e) => {
        const sc = app.cardMaps.byId.get(e.sourceCardId);
        const num = sc ? `${formatCardNumber(sc)} · ` : "";
        return { key: e.id, label: e.name, sub: `${num}${describeEffect(e)}`, right: formatEffectBadge(e) };
      }),
      onConfirm: ([effId]) => {
        const target = app.state.effects.find((e) => e.id === effId);
        app.state.effects = app.state.effects.filter((e) => e.id !== effId);
        app.state.hand.splice(index, 1);
        recordLastPlayedCard(card);
        addHistory("nullify", { card, delta: 0, note: `Removed ${target?.name || "effect"}` });
        commitState();
        showDiscordModal(card, `Nullified: ${target?.name || "negative effect"}`);
      }
    });
    return;
  }

  // Nullify All
  if (ef.type === "nullify_all") {
    const negs = app.state.effects.filter((e) => isNegativeEffect(e));
    app.state.effects = app.state.effects.filter((e) => !isNegativeEffect(e));
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    addHistory("nullify", { card, delta: 0, note: `Removed ${negs.length} negative effect(s)` });
    commitState();
    showDiscordModal(card, `Cleared ${negs.length} active curse/roadblock effect${negs.length === 1 ? "" : "s"}.`);
    return;
  }

  // Curse Deflect (counter in response to curse)
  if (ef.type === "curse_counter_discard") {
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    addHistory("nullify", { card, delta: 0, note: "Countered incoming curse" });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(card, "Played in response to a curse — curse effects ignored.");
    return;
  }

  // Last played card points
  if (ef.type === "last_played_card_points") {
    const prev = app.state.lastPlayedCard;
    if (!prev) {
      showToast("No previously played card recorded yet");
      return;
    }
    const gained = roundPoints(Math.max(0, prev.points), app.deck.rules.roundPointsTo);
    app.state.hand.splice(index, 1);
    app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
    recordLastPlayedCard(card);
    addHistory("play", { card, delta: gained, note: `Copied ${prev.name} (${fmtPoints(gained)} pts)` });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(card, `Earned ${fmtPoints(gained)} pts (value of ${prev.name}).`);
    return;
  }

  // Discard choice from hand & claim % (200% Power-up)
  if (ef.type === "discard_choice_claim") {
    const others = app.state.hand.filter((_, i) => i !== index);
    if (!others.length) {
      showToast("Need another card in hand to discard");
      return;
    }
    showCardPickerModal({
      title: card.name,
      subtitle: `Choose 1 other card from your hand to discard and claim ${ef.percent}% of its value:`,
      minSelect: 1,
      maxSelect: 1,
      confirmLabel: "Discard & Claim",
      items: others.map((it) => {
        const c = resolveCard(it.cardId);
        const ct = app.deck.categories[c.category] || { label: c.category };
        return {
          key: it.instanceId,
          label: c.name,
          sub: `${formatCardNumber(c)} · ${ct.label}`,
          right: `+${fmtPoints(claimDiscardPercent([c], ef.percent))} pts`
        };
      }),
      onConfirm: ([dropKey]) => {
        const vc = resolveCard(app.state.hand.find((h) => h.instanceId === dropKey)?.cardId);
        const gained = claimDiscardPercent([vc], ef.percent);
        app.state.hand = app.state.hand.filter((h) => h.instanceId !== item.instanceId && h.instanceId !== dropKey);
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        recordLastPlayedCard(card);
        addHistory("play", { card, delta: gained, note: `Cashed out ${vc.name} (${ef.percent}%)` });
        commitState();
        showDiscordModal(card, `Discarded ${vc.name} (${vc.points} pts) — claimed ${fmtPoints(gained)} pts.`);
      }
    });
    return;
  }

  // Steal from opponent -> saved as Pending Effect in Effects tab
  if (ef.type === "steal_opponent") {
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    const pendingKind = ef.mode === "choice" ? "steal_choice" : "steal_random";
    const rec = createPendingActionRecord(card, pendingKind, {
      mode: ef.mode,
      condition: ef.mode === "choice" ? "Choose 1 card from target team's hand" : "Receive 1 random card from target team's hand"
    });
    pushEffectChronological(app.state, rec);
    addHistory("play", { card, delta: 0, note: "Pending opponent response (Effects tab)" });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(
      card,
      ef.mode === "choice"
        ? "Show your entire hand and play effect for a card of my choice (no effect). Reply with the card number."
        : "Send 1 random card from your hand and play effect on it (no effect). Reply with the card number.",
      { subtitle: "Saved in Effects until the other team responds:" }
    );
    return;
  }

  // Pending timed draw (e.g., Tag Bounty 30)
  if (ef.type === "pending_conditional_draw") {
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    const rec = createPendingActionRecord(card, "conditional_draw", {
      minutes: ef.minutes,
      draw: ef.draw,
      pick: ef.pick,
      ignoreRoadblocks: ef.ignoreRoadblocks,
      bonusPoints: ef.bonusPoints || 0,
      isTag: Boolean(ef.isTag),
      requireDiscordProof: Boolean(ef.requireDiscordProof),
      condition: ef.condition || card.text
    });
    pushEffectChronological(app.state, rec);
    addHistory("play", { card, delta: 0, note: `Pending: ${ef.condition} (${ef.minutes} min)` });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(card, `Active for ${ef.minutes} min — claim in Effects when done.`);
    return;
  }

  // Conditional immediate draw (e.g., Long Layover: no transit in 30 min)
  if (ef.type === "conditional_draw_keep") {
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 8px;">Condition: <strong>${escapeHtml(ef.condition)}</strong></p><div class="muted">Claim now to draw &amp; keep ${ef.draw} cards, or save as Pending in Effects.</div>`;
    openModal({
      title: card.name,
      bodyEl: body,
      actions: [
        { label: "Cancel", cls: "btn-ghost", onClick: (close) => close() },
        {
          label: "Save Pending",
          cls: "btn-secondary",
          onClick: (close) => {
            close();
            app.state.hand.splice(index, 1);
            recordLastPlayedCard(card);
            pushEffectChronological(app.state, createPendingActionRecord(card, "conditional_draw", {
              draw: ef.draw, pick: ef.pick, ignoreRoadblocks: ef.ignoreRoadblocks, condition: ef.condition
            }));
            addHistory("play", { card, delta: 0, note: "Saved as pending action" });
            commitState();
            showToast(`${card.name} saved in Effects`);
          }
        },
        {
          label: `Draw ${ef.draw} Now`,
          cls: "btn-primary",
          onClick: (close) => {
            close();
            app.state.hand.splice(index, 1);
            recordLastPlayedCard(card);
            addHistory("play", { card, delta: 0, note: "Condition met — drew cards" });
            commitState();
            startDrawSession(ef.draw, ef.pick, false, { ignoreRoadblocks: ef.ignoreRoadblocks });
          }
        }
      ]
    });
    return;
  }

  // Empty hand draw (e.g., Last Ride: if 0 cards left after playing this, draw 2)
  if (ef.type === "empty_hand_draw") {
    const remaining = app.state.hand.length - 1;
    if (remaining !== 0) {
      showToast(`Hand must be empty after playing (would have ${remaining} left)`, { danger: true });
      return;
    }
    app.state.hand.splice(index, 1);
    recordLastPlayedCard(card);
    addHistory("play", { card, delta: 0, note: `Empty hand — drew ${ef.draw}` });
    commitState();
    startDrawSession(ef.draw, ef.pick, false);
    return;
  }

  // Exact hand count points (Four-Pack / Packed Bus)
  if (ef.type === "exact_hand_points") {
    const remaining = app.state.hand.length - 1;
    if (remaining !== ef.requiredCards) {
      showToast(`Need ${ef.requiredCards} cards left after playing (would have ${remaining})`, { danger: true });
      return;
    }
    app.state.hand.splice(index, 1);
    app.state.points = roundPoints(app.state.points + ef.rewardPoints, app.deck.rules.roundPointsTo);
    recordLastPlayedCard(card);
    addHistory("play", { card, delta: ef.rewardPoints, note: `Exact hand (${remaining} cards)` });
    app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
    commitState();
    showDiscordModal(card, `Had ${remaining} cards left — gained +${ef.rewardPoints} pts!`);
    return;
  }

  // Legacy Gambit: Coin flip
  if (ef.type === "coin_flip_points") {
    const won = Math.random() >= 0.5;
    const gained = won ? roundPoints(card.points * (ef.multiplier || 2), app.deck.rules.roundPointsTo) : 0;
    app.state.hand.splice(index, 1);
    app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
    recordLastPlayedCard(card);
    const note = won ? `Heads — won ${fmtPoints(gained)} pts` : "Tails — 0 pts";
    addHistory("play", { card, delta: gained, note });
    commitState();
    showDiscordModal(card, note);
    return;
  }

  // Legacy Gambit: Gift card for 125%
  if (ef.type === "gift_opponent_claim") {
    const others = app.state.hand.filter((_, i) => i !== index);
    if (!others.length) {
      showToast("Need another card in hand to transfer");
      return;
    }
    showCardPickerModal({
      title: card.name,
      subtitle: `Select a card to give away and claim ${ef.percent}% of its point value:`,
      minSelect: 1,
      maxSelect: 1,
      confirmLabel: "Transfer",
      items: others.map((it) => {
        const c = resolveCard(it.cardId);
        const ct = app.deck.categories[c.category] || { label: c.category };
        return {
          key: it.instanceId,
          label: c.name,
          sub: `${formatCardNumber(c)} · ${ct.label}`,
          right: `+${fmtPoints(claimDiscardPercent([c], ef.percent))} pts`
        };
      }),
      onConfirm: ([giftKey]) => {
        const gc = resolveCard(app.state.hand.find((h) => h.instanceId === giftKey)?.cardId);
        const gained = claimDiscardPercent([gc], ef.percent);
        app.state.hand = app.state.hand.filter((h) => h.instanceId !== item.instanceId && h.instanceId !== giftKey);
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        recordLastPlayedCard(card);
        const note = `Transferred ${gc.name} (${gc.points} pts) — claimed ${fmtPoints(gained)} pts`;
        addHistory("play", { card, delta: gained, note });
        commitState();
        showDiscordModal(card, note);
      }
    });
    return;
  }

  // Legacy Gambit: Refresh hand
  if (ef.type === "refresh_hand_choice") {
    const others = app.state.hand.filter((_, i) => i !== index);
    if (!others.length) {
      app.state.hand.splice(index, 1);
      recordLastPlayedCard(card);
      addHistory("play", { card, delta: 0, note: "Played with no other cards — drew 0" });
      commitState();
      showDiscordModal(card, "No other cards discarded.");
      return;
    }
    showCardPickerModal({
      title: card.name,
      subtitle: "Pick cards to discard and replace with the same number of new draws:",
      minSelect: 1,
      maxSelect: others.length,
      confirmLabel: "Discard & Redraw",
      items: others.map((it) => {
        const c = resolveCard(it.cardId);
        const ct = app.deck.categories[c.category] || { label: c.category };
        return { key: it.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${ct.label}`, right: `${c.points} pts` };
      }),
      onConfirm: (keys) => {
        const dropSet = new Set(keys);
        const dropped = app.state.hand.filter((h) => dropSet.has(h.instanceId)).map((h) => resolveCard(h.cardId));
        app.state.hand = app.state.hand.filter((h) => h.instanceId !== item.instanceId && !dropSet.has(h.instanceId));
        recordLastPlayedCard(card);
        addHistory("play", { card, delta: 0, note: `Swapped ${dropped.length} card(s) for fresh draws` });
        commitState();
        showToast(`Drawing ${dropped.length} replacement card${dropped.length === 1 ? "" : "s"}`);
        startDrawSession(dropped.length, dropped.length, false);
      }
    });
    return;
  }

  // Standard persistent Power-up (timed / charged / permanent passive)
  const effRec = createEffectRecord(card);
  app.state.hand.splice(index, 1);
  recordLastPlayedCard(card);
  if (effRec) {
    pushEffectChronological(app.state, effRec);
    addHistory("play", { card, delta: 0, note: describeEffect(effRec) });
  } else {
    addHistory("play", { card, delta: 0 });
  }
  app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
  commitState();
  showDiscordModal(card, effRec ? `Active: ${describeEffect(effRec)}` : "");
}

// =========================================================================
// Draw Session (Face-down Carousel -> Flip -> Roadblock Choice -> Boost Toggle -> Confirm)
// =========================================================================
function startDrawSession(baseDraw, basePick, isChallenge = true, opts = {}) {
  pruneExpiredEffects(app.state);
  const mods = computeEffectiveDrawPick(baseDraw, basePick, app.state, isChallenge);
  const effDraw = mods.effDraw;
  const effPick = mods.effPick;

  if (isChallenge) {
    consumeChallengePenaltyCharges(app.state);
  }

  if (effDraw <= 0) {
    addHistory("draw", { delta: 0, note: "0 cards drawn after modifiers" });
    commitState();
    showToast("0 cards drawn after active modifiers", { danger: true });
    return;
  }

  const drawnCards = [];
  for (let i = 0; i < effDraw; i++) {
    const c = drawOneFromShoe();
    if (!c) break;
    drawnCards.push({
      uid: uid("drw"),
      card: c,
      flipped: false,
      selected: false,
      redeemInstead: false,
      roadblockTriggered: false,
      roadblockNote: ""
    });
  }

  addHistory("draw", {
    delta: 0,
    title: `Drew ${drawnCards.length} card${drawnCards.length === 1 ? "" : "s"}`,
    note: isChallenge
      ? `Challenge · pick ${effPick === Infinity ? "any" : effPick}`
      : `Bonus draw · pick ${effPick === Infinity ? "any" : effPick}${opts.ignoreRoadblocks ? " · roadblocks ignored" : ""}`
  });
  saveState(app.state);

  app.drawSession = {
    cards: drawnCards,
    isChallenge,
    effectivePick: effPick,
    ignoreRoadblocks: Boolean(opts.ignoreRoadblocks),
    roadblockQueue: [],
    roadblockBusy: false,
    deferredRoadblocks: []
  };

  app.focusedDrawIndex = 0;
  renderDrawOverlay();
  $("#draw-overlay").classList.add("is-open");
}

function getHandSpaceRemaining() {
  return Math.max(0, getEffectiveHandLimit(app.state, app.deck) - app.state.hand.length);
}

function countSelectedHandCards(session) {
  return session.cards.filter((d) => d.selected && app.deck.categories[d.card.category]?.entersHand).length;
}

function countSelectedTotal(session) {
  return session.cards.filter((d) => d.selected).length;
}

function updateDrawAltButton() {
  const s = app.drawSession;
  const altBtn = $("#draw-alt-btn");
  if (!s || !altBtn) { altBtn?.classList.add("hidden"); return; }

  const d = s.cards[app.focusedDrawIndex];
  if (!d || !d.flipped || !d.selected) {
    altBtn.classList.add("hidden");
    return;
  }
  const cat = app.deck.categories[d.card.category];
  const isInstantPts = cat?.instantOnPick && d.card.effect?.type === "none";
  if (!cat?.instantOnPick || !cat?.allowRedeemInstead || isInstantPts) {
    altBtn.classList.add("hidden");
    return;
  }

  const mult = getPointMultiplierInfo(app.state, app.deck);
  const val = roundPoints(d.card.points * mult.factor, app.deck.rules.roundPointsTo);
  altBtn.textContent = d.redeemInstead ? "Apply Boost instead" : `Points instead (+${fmtPoints(val)})`;
  altBtn.classList.remove("hidden");
}

function updateDrawFooterAndStates() {
  const s = app.drawSession;
  if (!s) return;
  const unflipped = s.cards.filter((d) => !d.flipped).length;
  const pickedTotal = countSelectedTotal(s);
  const pickedHand = countSelectedHandCards(s);
  const space = getHandSpaceRemaining();
  const limitStr = s.effectivePick === Infinity ? "ANY" : String(s.effectivePick);
  const noAddNow = isNoAddActive(app.state);

  $("#draw-status-text").textContent =
    `Picked ${pickedTotal}/${limitStr} · Hand ${app.state.hand.length + pickedHand}/${getEffectiveHandLimit(app.state, app.deck)}` +
    (unflipped ? ` · ${unflipped} left to flip` : "");

  $("#draw-reveal-all-btn").classList.toggle("hidden", unflipped === 0);

  const requireFlip = app.deck.rules.requireAllCardsFlipped !== false;
  $("#draw-confirm-btn").disabled = (requireFlip && unflipped > 0) || s.roadblockBusy;

  const mult = getPointMultiplierInfo(app.state, app.deck);

  s.cards.forEach((d, idx) => {
    const slide = app.drawCarousel.slides[idx];
    if (!slide) return;
    const frame = slide.querySelector(".card-frame");
    if (!frame) return;
    const cat = app.deck.categories[d.card.category];
    const isInstantPts = cat.instantOnPick && d.card.effect?.type === "none";
    const isBoost = cat.instantOnPick && !isInstantPts;
    const cardPtsVal = roundPoints(d.card.points * mult.factor, app.deck.rules.roundPointsTo);

    frame.classList.toggle("is-selected", d.selected);
    if (d.selected) {
      frame.dataset.selectedKind = (isBoost && !d.redeemInstead) ? "boost" : "points";
      if (!isBoost && !isInstantPts) frame.dataset.selectedKind = "hand";
    } else {
      delete frame.dataset.selectedKind;
    }
    frame.classList.toggle("is-roadblock-triggered", d.roadblockTriggered);
    const blocked = d.flipped && cat.entersHand && noAddNow && !d.selected;
    frame.classList.toggle("is-blocked", blocked);

    let tag = frame.querySelector(".card-status-tag");
    if (!tag) {
      tag = document.createElement("div");
      tag.className = "card-status-tag";
      frame.appendChild(tag);
    }
    if (!d.flipped) {
      tag.textContent = "Tap to flip";
      tag.className = "card-status-tag is-tap";
    } else if (d.roadblockTriggered) {
      tag.textContent = d.roadblockNote || "Triggered";
      tag.className = "card-status-tag is-roadblock";
    } else if (d.selected && (isInstantPts || d.redeemInstead)) {
      tag.textContent = `Redeem +${fmtPoints(cardPtsVal)}`;
      tag.className = "card-status-tag is-pick";
    } else if (d.selected && isBoost) {
      tag.textContent = "Apply Boost";
      tag.className = "card-status-tag is-boost-selected";
    } else if (d.selected) {
      tag.textContent = "Picked";
      tag.className = "card-status-tag is-pick";
    } else if (blocked) {
      tag.textContent = "Add blocked";
      tag.className = "card-status-tag";
    } else if (cat.entersHand && pickedHand >= space) {
      tag.textContent = "Hand full";
      tag.className = "card-status-tag";
    } else if (isInstantPts) {
      tag.textContent = `Tap to pick (+${fmtPoints(cardPtsVal)})`;
      tag.className = "card-status-tag";
    } else if (isBoost) {
      tag.textContent = "Tap to pick (Boost)";
      tag.className = "card-status-tag";
    } else {
      tag.textContent = "Tap to pick";
      tag.className = "card-status-tag";
    }
  });

  updateDrawAltButton();
}

function processNextRoadblock() {
  const s = app.drawSession;
  if (!s || s.roadblockBusy) return;
  const nextItem = s.roadblockQueue.shift();
  if (!nextItem) {
    updateDrawFooterAndStates();
    return;
  }

  s.roadblockBusy = true;
  const d = nextItem;
  const card = d.card;
  d.roadblockTriggered = true;

  if (s.ignoreRoadblocks) {
    d.roadblockNote = "Ignored";
    addHistory("other", { card, delta: 0, note: "Roadblock ignored by Tag Bounty" });
    saveState(app.state);
    showToast(`Ignored roadblock: ${card.name}`);
    s.roadblockBusy = false;
    updateDrawFooterAndStates();
    processNextRoadblock();
    return;
  }

  const finishItem = () => {
    s.roadblockBusy = false;
    updateDrawFooterAndStates();
    processNextRoadblock();
  };

  if (app.deck.rules.allowTakeNegativePoints) {
    const penPts = getTakePenaltyPoints(card);
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 8px;"><strong>${escapeHtml(formatCardNumber(card))} · ${escapeHtml(card.name)}</strong></p><div class="muted">${escapeHtml(card.text)}</div>`;
    if (app.deck.rules.allowPenaltyPayoff) {
      const pCost = getEffectPayoffCost({ sourceCardId: card.id }, app.cardMaps, app.deck);
      const p = document.createElement("div");
      p.className = "code-meta";
      p.style.marginTop = "8px";
      p.textContent = `Payoff later if active: ${fmtPoints(pCost)} pts`;
      body.appendChild(p);
    }

    openModal({
      title: `Roadblock: ${card.name}`,
      bodyEl: body,
      locked: true,
      actions: [
        {
          label: `Take ${fmtSigned(penPts)} pts`,
          cls: "btn-danger",
          onClick: (close) => {
            close();
            d.roadblockNote = `${fmtSigned(penPts)} pts`;
            app.state.points = roundPoints(app.state.points + penPts, app.deck.rules.roundPointsTo);
            addHistory("roadblock", { card, delta: penPts, note: "Took negative points instead of effect" });
            commitState();
            showToast(`${card.name}: Took ${fmtSigned(penPts)} pts`, { danger: true });
            finishItem();
          }
        },
        {
          label: "Take Effect",
          cls: "btn-primary",
          onClick: (close) => {
            close();
            if (card.effect?.deferUntilAfterDraw) {
              d.roadblockNote = "After draw";
              s.deferredRoadblocks.push(card);
              showToast(`${card.name} will start after you finish picking`, { danger: true });
              finishItem();
              return;
            }
            d.roadblockNote = "Triggered";
            applyImmediateEffect(card, "roadblock", finishItem);
          }
        }
      ]
    });
    return;
  }

  // Legacy auto-trigger path if allowTakeNegativePoints is false
  if (card.effect?.deferUntilAfterDraw) {
    d.roadblockNote = "After draw";
    s.deferredRoadblocks.push(card);
    showToast(`${card.name} will start after you finish picking`, { danger: true });
    finishItem();
    return;
  }
  d.roadblockNote = "Triggered";
  applyImmediateEffect(card, "roadblock", finishItem);
}

function flipDrawCard(idx) {
  const s = app.drawSession;
  if (!s) return;
  const d = s.cards[idx];
  if (!d || d.flipped) return;

  d.flipped = true;
  const slide = app.drawCarousel.slides[idx];
  const frame = slide?.querySelector(".card-frame");
  if (frame) {
    frame.classList.remove("is-face-down");
    frame.classList.add("is-flipping", "just-revealed", "has-shimmer");
    setTimeout(() => {
      frame.classList.remove("is-flipping");
      frame.classList.add("is-static");
    }, 680);
  }

  const cat = app.deck.categories[d.card.category];
  if (cat?.instantOnDraw) {
    s.roadblockQueue.push(d);
    updateDrawFooterAndStates();
    processNextRoadblock();
    return;
  }
  updateDrawFooterAndStates();
}

function toggleSelectDrawCard(idx) {
  const s = app.drawSession;
  if (!s || s.roadblockBusy) return;
  const d = s.cards[idx];
  if (!d) return;

  if (!d.flipped) {
    flipDrawCard(idx);
    return;
  }

  const cat = app.deck.categories[d.card.category];
  if (cat.instantOnDraw || d.roadblockTriggered) {
    showToast("Roadblocks cannot be picked", { danger: true });
    return;
  }

  if (d.selected) {
    d.selected = false;
    d.redeemInstead = false;
    updateDrawFooterAndStates();
    return;
  }

  if (countSelectedTotal(s) >= s.effectivePick) {
    showToast(`Pick limit reached (${s.effectivePick})`);
    return;
  }

  if (cat.entersHand) {
    if (isNoAddActive(app.state)) {
      showToast("Cannot add cards to hand right now", { danger: true });
      return;
    }
    const space = getHandSpaceRemaining();
    if (countSelectedHandCards(s) >= space) {
      showToast("Hand is full — Points & Boosts can still be picked");
      return;
    }
  }

  d.selected = true;
  d.redeemInstead = false;
  updateDrawFooterAndStates();
}

function renderDrawOverlay() {
  const s = app.drawSession;
  if (!s) return;
  $("#draw-overlay-title").textContent = `Draw ${s.cards.length} · Pick ${s.effectivePick === Infinity ? "ANY" : s.effectivePick}`;

  const slides = s.cards.map((d) =>
    buildCardElement(d.card, {
      faceDown: !d.flipped,
      showBack: true,
      shimmer: d.flipped,
      statusText: d.flipped ? "" : "Tap to flip",
      statusClass: "is-tap"
    })
  );

  app.drawCarousel.setSlides(slides, 0);
  updateDrawFooterAndStates();
}

function redeemInstantCard(card) {
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const gained = roundPoints(card.points * mult.factor, app.deck.rules.roundPointsTo);
  app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
  const chargesUsed = consumePointCardCharges(app.state);
  recordLastPlayedCard(card);
  const note = mult.factor !== 1
    ? `Instant · Multiplier ${mult.label}${chargesUsed ? ` (${chargesUsed} charge used)` : ""}`
    : "Instant";
  addHistory("redeem", { card, delta: gained, note });
  commitState();
  showToast(`Redeemed ${card.name} (${fmtSigned(gained)} pts)`);
}

function finalizeDrawSession() {
  const s = app.drawSession;
  if (!s || s.roadblockBusy) return;

  const pickedBoosts = [];
  const pickedInstantPoints = [];
  const deferredRoadblocks = s.deferredRoadblocks.slice();
  let addedToHand = 0;

  for (const d of s.cards) {
    if (!d.selected) continue;
    const cat = app.deck.categories[d.card.category];
    if (cat.instantOnPick) {
      if (d.card.effect?.type === "none" || d.redeemInstead) {
        pickedInstantPoints.push(d.card);
      } else {
        pickedBoosts.push(d.card);
      }
    } else if (cat.entersHand) {
      app.state.hand.push({ instanceId: uid("ci"), cardId: d.card.id, addedAt: Date.now() });
      addHistory("pick", { card: d.card, delta: 0 });
      addedToHand += 1;
    }
  }

  $("#draw-overlay").classList.remove("is-open");
  app.drawSession = null;
  if (addedToHand > 0) {
    app.focusedHandIndex = app.state.hand.length - 1;
  }
  commitState();

  // Execute in clean sequence: Boosts -> Instant Points -> Deferred Roadblocks (e.g. Full Bus 30)
  const runDeferred = () => {
    const rb = deferredRoadblocks.shift();
    if (!rb) return;
    applyImmediateEffect(rb, "roadblock", runDeferred);
  };
  const runBoosts = () => {
    const nextBoost = pickedBoosts.shift();
    if (nextBoost) {
      applyImmediateEffect(nextBoost, "boost", runBoosts);
      return;
    }
    pickedInstantPoints.forEach((card) => redeemInstantCard(card));
    runDeferred();
  };
  runBoosts();
}

// =========================================================================
// Rendering Views
// =========================================================================
function renderTopStrip() {
  $("#score-value").textContent = fmtPoints(app.state.points);
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const pill = $("#mult-pill");
  if (mult.factor !== 1) {
    pill.textContent = mult.label;
    pill.className = `mult-pill ${mult.factor > 1 ? "is-good" : "is-bad"}`;
    pill.classList.remove("hidden");
  } else if (mult.active.length) {
    pill.textContent = "1×";
    pill.className = "mult-pill is-neutral";
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }

  const handLimit = getEffectiveHandLimit(app.state, app.deck);
  const handPill = $("#hand-limit-pill");
  handPill.textContent = `${app.state.hand.length}/${handLimit}`;
  handPill.classList.toggle("is-over", app.state.hand.length > handLimit);

  const effBtn = $("#effects-pill");
  const count = app.state.effects.length;
  const soon = soonestTimerMs(app.state);
  effBtn.classList.toggle("has-effects", count > 0);
  if (count > 0) {
    effBtn.textContent = soon ? `${count} · ${formatEffectBadge({ expiresAt: Date.now() + soon })}` : `${count} Active`;
  } else {
    effBtn.textContent = "0 Active";
  }

  const navBadge = $("#nav-effects-badge");
  navBadge.textContent = String(count);
  navBadge.classList.toggle("hidden", count === 0);
}

function renderHomeView() {
  const strip = $("#home-banners");
  strip.innerHTML = "";
  const limit = getEffectiveHandLimit(app.state, app.deck);
  if (app.state.hand.length > limit) {
    const ch = document.createElement("span");
    ch.className = "banner-chip";
    ch.textContent = `${app.state.hand.length - limit} over limit`;
    strip.appendChild(ch);
  }
  if (isNoPlayActive(app.state)) {
    const ch = document.createElement("span");
    ch.className = "banner-chip";
    ch.textContent = "Play locked";
    strip.appendChild(ch);
  }
  if (isNoAddActive(app.state)) {
    const ch = document.createElement("span");
    ch.className = "banner-chip";
    ch.textContent = "Add locked";
    strip.appendChild(ch);
  }
  const pendCount = app.state.effects.filter((e) => isPendingEffect(e)).length;
  if (pendCount > 0) {
    const ch = document.createElement("button");
    ch.type = "button";
    ch.className = "banner-chip is-purple";
    ch.textContent = `${pendCount} pending`;
    ch.addEventListener("click", () => switchView("effects"));
    strip.appendChild(ch);
  }

  const emptyEl = $("#hand-empty");
  const carouselEl = $("#hand-carousel");

  if (!app.state.hand.length) {
    carouselEl.classList.add("hidden");
    emptyEl.classList.remove("hidden");
    $("#empty-slot-label").textContent = `0 / ${limit}`;
    $("#card-actions").innerHTML = "";
  } else {
    emptyEl.classList.add("hidden");
    carouselEl.classList.remove("hidden");
    const slides = app.state.hand.map((item) => buildCardElement(resolveCard(item.cardId), { shimmer: false, showBack: false }));
    const clampedIdx = Math.max(0, Math.min(slides.length - 1, app.focusedHandIndex));
    app.focusedHandIndex = clampedIdx;
    app.handCarousel.setSlides(slides, clampedIdx);
    renderFocusedCardActions(clampedIdx);
  }

  const mods = computeEffectiveDrawPick(app.drawInput.draw, app.drawInput.pick, app.state, app.drawInput.isChallenge);
  $("#draw-val").textContent = String(app.drawInput.draw);
  $("#pick-val").textContent = String(app.drawInput.pick);
  $("#challenge-check").checked = app.drawInput.isChallenge;

  const dMod = $("#draw-mod-label");
  if (mods.drawDelta !== 0) {
    dMod.textContent = `→ ${mods.effDraw}`;
    dMod.className = `stepper-mod ${mods.drawDelta > 0 ? "" : "is-bad"}`;
  } else {
    dMod.textContent = "";
  }

  const pMod = $("#pick-mod-label");
  if (mods.pickUnlimited) {
    pMod.textContent = "→ ANY";
    pMod.className = "stepper-mod is-purple";
  } else if (mods.pickDelta !== 0) {
    pMod.textContent = `→ ${mods.effPick}`;
    pMod.className = `stepper-mod ${mods.pickDelta > 0 ? "" : "is-bad"}`;
  } else {
    pMod.textContent = "";
  }
}

function renderFocusedCardActions(idx) {
  const wrap = $("#card-actions");
  wrap.innerHTML = "";
  const item = app.state.hand[idx];
  if (!item) return;
  const card = resolveCard(item.cardId);
  const cat = app.deck.categories[card.category] || {};
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const redeemedVal = roundPoints(card.points * mult.factor, app.deck.rules.roundPointsTo);
  const noPlay = isNoPlayActive(app.state);

  const redeemBtn = document.createElement("button");
  redeemBtn.type = "button";
  redeemBtn.className = "btn btn-primary btn-sm";
  redeemBtn.textContent = mult.factor !== 1 ? `Redeem +${fmtPoints(redeemedVal)} (${mult.label})` : `Redeem +${fmtPoints(redeemedVal)}`;
  redeemBtn.addEventListener("click", () => redeemHandCard(idx));
  wrap.appendChild(redeemBtn);

  if (cat.playable) {
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.disabled = noPlay;
    playBtn.textContent = noPlay ? "Locked" : "Play Effect";
    playBtn.addEventListener("click", () => playHandCard(idx));
    wrap.appendChild(playBtn);
  }

  if (cat.requiresDiscordCopy) {
    const cpBtn = document.createElement("button");
    cpBtn.type = "button";
    cpBtn.className = "btn btn-ghost btn-sm";
    cpBtn.textContent = "Discord";
    cpBtn.title = "Copy formatted Discord message";
    cpBtn.addEventListener("click", async () => {
      const ok = await copyText(formatDiscordMessage(card, app.deck));
      showToast(ok ? "Copied for Discord" : "Copy failed", { danger: !ok });
    });
    wrap.appendChild(cpBtn);
  }

  const discBtn = document.createElement("button");
  discBtn.type = "button";
  discBtn.className = "btn btn-danger btn-sm";
  discBtn.textContent = "Discard";
  discBtn.addEventListener("click", () => discardHandCard(idx));
  wrap.appendChild(discBtn);
}

function confirmPayOffEffect(effId) {
  const eff = app.state.effects.find((e) => e.id === effId);
  if (!eff || !isNegativeEffect(eff) || !app.deck.rules.allowPenaltyPayoff) return;
  const cost = getEffectPayoffCost(eff, app.cardMaps, app.deck);
  const allowDebt = Boolean(app.deck.rules.allowPayoffNegativePoints);
  if (!allowDebt && app.state.points < cost) {
    showToast(`Need ${fmtPoints(cost)} pts to pay off (have ${fmtPoints(app.state.points)})`, { danger: true });
    return;
  }

  const afterPts = roundPoints(app.state.points - cost, app.deck.rules.roundPointsTo);
  const body = document.createElement("div");
  body.innerHTML = `<p style="margin:0 0 8px;">Remove <strong>${escapeHtml(eff.name)}</strong> immediately for <strong style="color:var(--danger);">${fmtPoints(cost)} pts</strong>?</p><div class="code-meta">Points: ${fmtPoints(app.state.points)} → ${fmtPoints(afterPts)}</div>`;

  openModal({
    title: "Pay Off Penalty",
    bodyEl: body,
    actions: [
      { label: "Cancel", cls: "btn-ghost", onClick: (close) => close() },
      {
        label: `Pay −${fmtPoints(cost)} pts`,
        cls: "btn-danger",
        onClick: (close) => {
          close();
          const stillThere = app.state.effects.find((e) => e.id === effId);
          if (!stillThere) { showToast("Effect already ended"); renderAll(); return; }
          const srcCard = app.cardMaps.byId.get(stillThere.sourceCardId) || null;
          app.state.effects = app.state.effects.filter((e) => e.id !== effId);
          app.state.points = roundPoints(app.state.points - cost, app.deck.rules.roundPointsTo);
          addHistory("payoff", {
            card: srcCard,
            title: srcCard ? srcCard.name : stillThere.name,
            delta: -cost,
            note: `Paid off active effect (${fmtPoints(cost)} pts)`,
            forceNote: true
          });
          commitState();
          showToast(`Paid off ${stillThere.name} (−${fmtPoints(cost)} pts)`);
        }
      }
    ]
  });
}

function handleResolvePending(eff) {
  const payload = parsePendingPayload(eff);
  const srcCard = resolveCard(eff.sourceCardId);
  if (!payload) return;

  if (payload.pendingKind === "steal_random" || payload.pendingKind === "steal_choice" || payload.pendingKind === "swap_random") {
    openAddReceivedCardModal(
      `Resolve: ${eff.name}`,
      payload.pendingKind === "swap_random"
        ? `Select the random card received in exchange for ${payload.sentCardName || "your card"}:`
        : `Select the card stolen via ${eff.name}:`,
      `Resolved ${eff.name}`,
      () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
      }
    );
    return;
  }

  if (payload.pendingKind === "conditional_draw") {
    const tagPts = payload.isTag ? getTagRewardPoints(app.state, payload.bonusPoints || 15) : (payload.bonusPoints || 0);
    const body = document.createElement("div");
    body.innerHTML = `<p style="margin:0 0 8px;"><strong>${escapeHtml(payload.condition)}</strong></p><div class="muted">Claim to draw ${payload.draw} and keep ${payload.pick}${payload.ignoreRoadblocks ? " (ignoring roadblocks)" : ""}${tagPts ? ` + ${tagPts} pts` : ""}.</div>`;
    openModal({
      title: `Claim: ${eff.name}`,
      bodyEl: body,
      actions: [
        { label: "Cancel", cls: "btn-ghost", onClick: (close) => close() },
        {
          label: `Claim${tagPts ? ` (+${tagPts} pts)` : ""}`,
          cls: "btn-primary",
          onClick: (close) => {
            close();
            app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
            if (tagPts > 0) {
              app.state.points = roundPoints(app.state.points + tagPts, app.deck.rules.roundPointsTo);
            }
            addHistory("other", { card: srcCard, delta: tagPts, note: `Completed ${eff.name}`, forceNote: true });
            commitState();
            startDrawSession(payload.draw, payload.pick, false, { ignoreRoadblocks: payload.ignoreRoadblocks });
          }
        }
      ]
    });
  }
}

function renderEffectsView() {
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const limit = getEffectiveHandLimit(app.state, app.deck);
  $("#eff-mult-stat").textContent = mult.label;
  $("#eff-hand-stat").textContent = `${app.state.hand.length}/${limit}`;
  $("#eff-chal-stat").textContent = String(app.state.challengesCompleted || 0);

  const chainEl = $("#mult-chain");
  if (mult.chain) {
    chainEl.textContent = `Order: ${mult.chain}`;
    chainEl.classList.remove("hidden");
  } else {
    chainEl.classList.add("hidden");
  }

  const list = $("#effects-list");
  list.innerHTML = "";
  const now = Date.now();
  const ordered = sortEffectsChronologically(app.state.effects.slice());
  if (!ordered.length) {
    list.innerHTML = `<div class="empty-state">No active buffs, roadblocks, curses, or pending actions.</div>`;
    return;
  }

  const allowPayoff = Boolean(app.deck.rules.allowPenaltyPayoff);
  const allowDebt = Boolean(app.deck.rules.allowPayoffNegativePoints);

  ordered.forEach((eff, idx) => {
    const pend = isPendingEffect(eff);
    const bad = isNegativeEffect(eff);
    const srcCard = app.cardMaps.byId.get(eff.sourceCardId);
    const numTxt = srcCard ? `${formatCardNumber(srcCard)} · ` : "";
    const row = document.createElement("div");
    row.className = "effect-row";

    const tagCls = pend ? "is-pending" : (bad ? "is-bad" : "is-good");
    const tagLbl = pend ? "Pending" : (bad ? "Debuff" : "Buff");
    const orderHtml = ordered.length > 1 ? `<span class="effect-order">#${idx + 1}</span>` : "";

    const info = document.createElement("div");
    info.className = "effect-info";
    info.innerHTML = `
      <div class="effect-name">
        ${orderHtml}
        <span class="effect-tag ${tagCls}">${tagLbl}</span>
        <span>${escapeHtml(eff.name)}</span>
      </div>
      <div class="effect-desc">${escapeHtml(numTxt + describeEffect(eff, now))}</div>
    `;

    const right = document.createElement("div");
    right.className = "effect-right";

    const timer = document.createElement("div");
    timer.className = "effect-timer";
    timer.dataset.effectId = eff.id;
    timer.textContent = formatEffectBadge(eff, now);
    right.appendChild(timer);

    const acts = document.createElement("div");
    acts.className = "effect-actions";

    if (pend) {
      const payload = parsePendingPayload(eff);
      const resBtn = document.createElement("button");
      resBtn.type = "button";
      resBtn.className = "btn-effect-act is-primary";
      resBtn.textContent = payload?.pendingKind === "conditional_draw" ? "Claim" : "Add Card";
      resBtn.addEventListener("click", () => handleResolvePending(eff));
      acts.appendChild(resBtn);

      if (srcCard && (payload?.pendingKind?.startsWith("steal") || payload?.pendingKind === "swap_random" || payload?.requireDiscordProof)) {
        const dcBtn = document.createElement("button");
        dcBtn.type = "button";
        dcBtn.className = "btn-effect-act";
        dcBtn.textContent = "Discord";
        dcBtn.addEventListener("click", async () => {
          const ok = await copyText(formatDiscordMessage(srcCard, app.deck));
          showToast(ok ? "Copied for Discord" : "Copy failed", { danger: !ok });
        });
        acts.appendChild(dcBtn);
      }

      const cxBtn = document.createElement("button");
      cxBtn.type = "button";
      cxBtn.className = "btn-effect-act is-subtle";
      cxBtn.textContent = "Clear";
      cxBtn.addEventListener("click", () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
        addHistory("other", { card: srcCard || null, title: eff.name, delta: 0, note: "Cleared pending action" });
        commitState();
        showToast(`Cleared ${eff.name}`);
      });
      acts.appendChild(cxBtn);
    } else if (eff.type === "ignore_nearby_once") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-effect-act is-primary";
      btn.textContent = "Mark Used";
      btn.addEventListener("click", () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
        addHistory("other", { card: srcCard || null, title: eff.name, delta: 0, note: "Used nearby-rule skip" });
        commitState();
      });
      acts.appendChild(btn);
    } else if (eff.type === "curse_jacks_or_lose") {
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-effect-act is-primary";
      doneBtn.textContent = "Done";
      doneBtn.addEventListener("click", () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
        addHistory("other", { card: srcCard || null, title: eff.name, delta: 0, note: "Completed jumping jacks" });
        commitState();
      });
      acts.appendChild(doneBtn);

      const loseBtn = document.createElement("button");
      loseBtn.type = "button";
      loseBtn.className = "btn-payoff";
      loseBtn.textContent = `−${fmtPoints(eff.value)} pts`;
      loseBtn.addEventListener("click", () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
        app.state.points = roundPoints(app.state.points - eff.value, app.deck.rules.roundPointsTo);
        addHistory("curse_in", { card: srcCard || null, title: eff.name, delta: -eff.value, note: "Skipped jumping jacks" });
        commitState();
      });
      acts.appendChild(loseBtn);
    } else if (eff.type === "curse_task_before_challenge" || eff.type === "bus_min_stops") {
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "btn-effect-act is-primary";
      doneBtn.textContent = "Done";
      doneBtn.addEventListener("click", () => {
        app.state.effects = app.state.effects.filter((e) => e.id !== eff.id);
        addHistory("other", { card: srcCard || null, title: eff.name, delta: 0, note: "Completed task" });
        commitState();
      });
      acts.appendChild(doneBtn);
    } else if (eff.type === "perm_tag_bonus") {
      const tagBtn = document.createElement("button");
      tagBtn.type = "button";
      tagBtn.className = "btn-effect-act is-primary";
      tagBtn.textContent = `+${fmtPoints(eff.value)} Tag`;
      tagBtn.addEventListener("click", () => {
        app.state.points = roundPoints(app.state.points + eff.value, app.deck.rules.roundPointsTo);
        addHistory("other", { card: srcCard || null, title: "Tagged Team", delta: eff.value, note: "Prime Bounty bonus", forceNote: true });
        commitState();
        showToast(`+${fmtPoints(eff.value)} pts (tag)`);
      });
      acts.appendChild(tagBtn);
    } else if (eff.type === "perm_new_route_bonus") {
      const rtBtn = document.createElement("button");
      rtBtn.type = "button";
      rtBtn.className = "btn-effect-act is-primary";
      rtBtn.textContent = `+${fmtPoints(eff.value)} Route`;
      rtBtn.addEventListener("click", () => {
        app.state.points = roundPoints(app.state.points + eff.value, app.deck.rules.roundPointsTo);
        addHistory("other", { card: srcCard || null, title: "New Bus Route", delta: eff.value, note: "Explorer Pass bonus", forceNote: true });
        commitState();
        showToast(`+${fmtPoints(eff.value)} pt (new route)`);
      });
      acts.appendChild(rtBtn);
    } else if (eff.type === "no_disembark_zone_time" && srcCard) {
      const dcBtn = document.createElement("button");
      dcBtn.type = "button";
      dcBtn.className = "btn-effect-act";
      dcBtn.textContent = "Discord";
      dcBtn.addEventListener("click", async () => {
        const ok = await copyText(formatDiscordMessage(srcCard, app.deck));
        showToast(ok ? "Copied for Discord" : "Copy failed", { danger: !ok });
      });
      acts.appendChild(dcBtn);
    }

    if (bad && allowPayoff) {
      const cost = getEffectPayoffCost(eff, app.cardMaps, app.deck);
      const canAfford = allowDebt || app.state.points >= cost;
      const payBtn = document.createElement("button");
      payBtn.type = "button";
      payBtn.className = "btn-payoff";
      payBtn.disabled = !canAfford;
      payBtn.textContent = `Pay Off (${fmtPoints(cost)})`;
      payBtn.title = canAfford ? `Remove immediately for ${fmtPoints(cost)} pts` : `Need ${fmtPoints(cost)} pts (have ${fmtPoints(app.state.points)})`;
      payBtn.addEventListener("click", () => confirmPayOffEffect(eff.id));
      acts.appendChild(payBtn);
    }

    if (acts.children.length > 0) right.appendChild(acts);
    row.appendChild(info);
    row.appendChild(right);
    list.appendChild(row);
  });
}

function tickEffectTimersInPlace() {
  const now = Date.now();
  document.querySelectorAll("#effects-list .effect-timer[data-effect-id]").forEach((el) => {
    const eff = app.state.effects.find((e) => e.id === el.dataset.effectId);
    if (eff) el.textContent = formatEffectBadge(eff, now);
  });
}

function renderHistoryView() {
  const list = $("#history-list");
  list.innerHTML = "";
  const filter = app.historyFilter;
  const rows = app.state.history.filter((h) => {
    if (filter === "all") return true;
    if (filter === "manual") {
      return ["manual_pts", "manual_effect", "manual_card", "deck_switch", "challenge"].includes(h.action);
    }
    if (filter === "penalties") return h.action === "roadblock" || h.action === "curse_in" || h.action === "payoff";
    if (filter === "cards") return ["redeem", "play", "boost", "discard", "pick"].includes(h.action);
    return true;
  });

  if (!rows.length) {
    list.innerHTML = `<div class="empty-state">No entries yet.</div>`;
    return;
  }

  const labelMap = {
    draw: "Draw", pick: "Picked", redeem: "Redeemed", play: "Played",
    discard: "Discarded", roadblock: "Roadblock", boost: "Boost",
    curse_in: "Curse Applied", manual_pts: "Manual Points",
    manual_effect: "Manual Effect", manual_card: "Manual Card",
    deck_switch: "Deck Switch", challenge: "Challenge",
    nullify: "Nullify", payoff: "Paid Off", other: "Event"
  };

  rows.forEach((h) => {
    const el = document.createElement("div");
    el.className = "history-row";
    const deltaCls = h.delta > 0 ? "pos" : h.delta < 0 ? "neg" : "zero";
    const deltaStr = h.delta !== 0 ? `${fmtSigned(h.delta)} pts` : "—";
    const hCard = h.cardId ? app.cardMaps.byId.get(h.cardId) : null;
    const hNum = hCard ? ` · ${formatCardNumber(hCard)}` : "";
    el.innerHTML = `
      <div class="history-main">${escapeHtml(h.title)}</div>
      <div class="history-delta ${deltaCls}">${escapeHtml(deltaStr)}</div>
      <div class="history-meta">${escapeHtml(fmtClock(h.ts))}${escapeHtml(hNum)} · ${escapeHtml(labelMap[h.action] || h.action)}${h.note ? ` · ${escapeHtml(h.note)}` : ""}</div>
    `;
    list.appendChild(el);
  });
}

function renderActiveEffectRemoveSelect() {
  const sel = $("#admin-rm-effect-select");
  const btn = $("#admin-rm-effect-btn");
  if (!sel || !btn) return;
  sel.innerHTML = "";
  const ordered = sortEffectsChronologically(app.state.effects.slice());
  if (!ordered.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No active effects";
    sel.appendChild(opt);
    btn.disabled = true;
    return;
  }
  ordered.forEach((eff, idx) => {
    const opt = document.createElement("option");
    opt.value = eff.id;
    opt.textContent = `#${idx + 1} · ${eff.name} (${formatEffectBadge(eff)})`;
    sel.appendChild(opt);
  });
  btn.disabled = false;
}

function renderMenuDeckTools() {
  const switchSel = $("#deck-switch-select");
  if (switchSel) {
    switchSel.innerHTML = "";
    DECK_PRESETS.forEach((preset) => {
      const opt = document.createElement("option");
      opt.value = preset.id;
      opt.textContent = preset.label;
      opt.selected = app.presetId === preset.id && !app.isCustomDeck;
      switchSel.appendChild(opt);
    });
  }

  const curseSel = $("#incoming-curse-select");
  curseSel.innerHTML = "";
  app.deck.cards
    .filter((c) => c.category === "curse")
    .forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${formatCardNumber(c)} · ${c.name} — ${c.text}`;
      curseSel.appendChild(opt);
    });

  const adminSel = $("#admin-card-select");
  adminSel.innerHTML = "";
  app.deck.cards
    .filter((c) => app.deck.categories[c.category]?.entersHand)
    .sort((a, b) => (a.code ?? 0) - (b.code ?? 0))
    .forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${formatCardNumber(c)} · [${app.deck.categories[c.category].shortLabel}] ${c.name} (${c.points} pts)`;
      adminSel.appendChild(opt);
    });

  const effSel = $("#admin-effect-select");
  effSel.innerHTML = "";
  app.deck.cards
    .filter((c) => isPersistentEffectType(c.effect?.type))
    .sort((a, b) => (a.code ?? 0) - (b.code ?? 0))
    .forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${formatCardNumber(c)} · [${app.deck.categories[c.category].shortLabel}] ${c.name}`;
      effSel.appendChild(opt);
    });

  const stats = computeDeckStats(app.deck);
  const presetInfo = getDeckPreset(app.presetId);
  const srcTag = app.isCustomDeck ? "custom JSON" : (presetInfo ? presetInfo.path.replace("./data/", "") : "deck.json");
  const payoffTag = app.deck.rules.allowPenaltyPayoff ? `payoff ON (${app.deck.rules.cursePayoffMultiplier}×, min ${app.deck.rules.cursePayoffMinCost})` : "payoff OFF";
  $("#deck-meta-line").textContent =
    `${app.deck.meta.name} (${srcTag}) · ${stats.total} cards · median ${fmtPoints(stats.median)} pts · ${payoffTag} · ${app.state.shoe.length} left in shoe`;

  const tbody = $("#deck-stats-body");
  tbody.innerHTML = "";
  Object.entries(app.deck.categories).forEach(([key, cat]) => {
    const cnt = stats.byCat[key] || 0;
    const pct = stats.total ? ((cnt / stats.total) * 100).toFixed(1) : "0.0";
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${escapeHtml(cat.label)}</td><td class="num">${cnt}</td><td class="num">${pct}%</td>`;
    tbody.appendChild(tr);
  });

  renderActiveEffectRemoveSelect();
}

function renderQuickLinks() {
  const linksCfg = app.deck?.links || {};
  const mapUrl = sanitizeHttpUrl(app.prefs.mapUrl || linksCfg.mapUrl || "");
  const sheetUrl = sanitizeHttpUrl(app.prefs.sheetUrl || linksCfg.sheetUrl || "");
  const rulebookUrl = sanitizeHttpUrl(app.prefs.rulebookUrl || linksCfg.rulebookUrl || "");

  const bindLink = (id, url, fallbackLabel, cfgLabel) => {
    const el = $(id);
    el.textContent = cfgLabel || fallbackLabel;
    if (url) {
      el.href = url;
      el.classList.remove("is-disabled");
      el.removeAttribute("aria-disabled");
    } else {
      el.removeAttribute("href");
      el.classList.add("is-disabled");
      el.setAttribute("aria-disabled", "true");
    }
  };

  bindLink("#map-link-btn", mapUrl, "Transit Map", linksCfg.mapLabel);
  bindLink("#sheet-link-btn", sheetUrl, "Point Entry Sheet", linksCfg.sheetLabel);
  bindLink("#rulebook-link-btn", rulebookUrl, "Rulebook", linksCfg.rulebookLabel);

  $("#map-url-input").value = app.prefs.mapUrl || "";
  $("#sheet-url-input").value = app.prefs.sheetUrl || "";
  $("#rulebook-url-input").value = app.prefs.rulebookUrl || "";
}

function renderCardArtControls() {
  const frontSel = $("#front-art-select");
  const backSel = $("#back-art-select");
  const list = $("#category-colors-list");
  if (!frontSel || !backSel || !list) return;

  const frontArt = app.prefs.cardFrontArt || "default";
  const backArt = app.prefs.cardBackArt || "default";
  const customColors = app.prefs.categoryColors || {};
  frontSel.value = frontArt;
  backSel.value = backArt;

  list.innerHTML = "";
  Object.entries(app.deck.categories).forEach(([catKey, catCfg]) => {
    const effective = getCategoryColor(catCfg, isDarkMode(), customColors[catKey], frontArt, catKey);
    const row = document.createElement("div");
    row.className = "color-row";

    const lbl = document.createElement("span");
    lbl.className = "color-row-label";
    lbl.textContent = catCfg.label || catKey;

    const ctrls = document.createElement("div");
    ctrls.className = "color-row-controls";

    const hexTxt = document.createElement("span");
    hexTxt.className = "color-hex";
    hexTxt.textContent = effective;

    const input = document.createElement("input");
    input.type = "color";
    input.className = "color-swatch";
    input.value = /^#[0-9a-fA-F]{6}$/.test(effective) ? effective : getDefaultCategoryColor(catKey, catCfg, frontArt, isDarkMode());
    input.setAttribute("aria-label", `${catCfg.label || catKey} base color`);
    input.addEventListener("input", () => {
      if (!app.prefs.categoryColors) app.prefs.categoryColors = {};
      app.prefs.categoryColors[catKey] = input.value;
      hexTxt.textContent = input.value;
      savePrefs(app.prefs);
      renderHomeView();
      if (app.drawSession) renderDrawOverlay();
    });

    ctrls.appendChild(hexTxt);
    ctrls.appendChild(input);
    row.appendChild(lbl);
    row.appendChild(ctrls);
    list.appendChild(row);
  });
}

function renderAll() {
  renderTopStrip();
  renderHomeView();
  renderEffectsView();
  renderHistoryView();
  renderActiveEffectRemoveSelect();
}

function switchView(name) {
  app.activeView = name;
  document.querySelectorAll(".view").forEach((el) => {
    el.classList.toggle("is-active", el.dataset.view === name);
  });
  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.toggle("is-active", el.dataset.nav === name);
  });
  if (name === "home") {
    requestAnimationFrame(() => app.handCarousel?.refreshGeometry());
  }
  if (name === "effects") renderEffectsView();
  if (name === "history") renderHistoryView();
  if (name === "menu") renderActiveEffectRemoveSelect();
}

async function handleSwitchDeckPreset(targetId) {
  const reason = $("#deck-switch-reason").value.trim();
  if (!reason) {
    showToast("Enter a reason before switching decks", { danger: true });
    $("#deck-switch-reason").focus();
    return;
  }
  if (targetId === app.presetId && !app.isCustomDeck) {
    showToast("That deck is already active");
    return;
  }
  try {
    const prevName = app.deck.meta.name;
    const loaded = await fetchDeckPreset(targetId);
    app.deck = loaded.deck;
    app.presetId = loaded.presetId;
    app.isCustomDeck = false;
    app.cardMaps = buildCardMaps(app.deck);
    app.state.shoe = shuffle(buildShoePool(app.deck));
    for (const h of app.state.hand) {
      const idx = app.state.shoe.indexOf(h.cardId);
      if (idx !== -1) app.state.shoe.splice(idx, 1);
    }
    if (app.drawSession) {
      $("#draw-overlay").classList.remove("is-open");
      app.drawSession = null;
    }
    await preloadCardTemplates(app.deck);
    addHistory("deck_switch", {
      title: `Deck: ${prevName} → ${app.deck.meta.name}`,
      delta: 0,
      note: reason,
      forceNote: true
    });
    $("#deck-switch-reason").value = "";
    renderMenuDeckTools();
    renderQuickLinks();
    renderCardArtControls();
    commitState();
    showToast(`Switched to ${app.deck.meta.name}`);
  } catch (err) {
    showToast(err.message, { danger: true });
  }
}

// =========================================================================
// Event Wiring
// =========================================================================
function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.nav));
  });

  $("#effects-pill").addEventListener("click", () => switchView("effects"));
  $("#hand-limit-pill").addEventListener("click", () => switchView("home"));

  $("#draw-dec").addEventListener("click", () => { app.drawInput.draw = clamp(app.drawInput.draw - 1, 0, 15); renderHomeView(); });
  $("#draw-inc").addEventListener("click", () => { app.drawInput.draw = clamp(app.drawInput.draw + 1, 0, 15); renderHomeView(); });
  $("#pick-dec").addEventListener("click", () => { app.drawInput.pick = clamp(app.drawInput.pick - 1, 0, 15); renderHomeView(); });
  $("#pick-inc").addEventListener("click", () => { app.drawInput.pick = clamp(app.drawInput.pick + 1, 0, 15); renderHomeView(); });
  $("#challenge-check").addEventListener("change", (e) => { app.drawInput.isChallenge = e.target.checked; renderHomeView(); });

  $("#draw-btn").addEventListener("click", () => {
    startDrawSession(app.drawInput.draw, app.drawInput.pick, app.drawInput.isChallenge);
  });

  $("#draw-reveal-all-btn").addEventListener("click", () => {
    if (!app.drawSession) return;
    app.drawSession.cards.forEach((d, idx) => {
      if (!d.flipped) flipDrawCard(idx);
    });
  });

  $("#draw-alt-btn").addEventListener("click", () => {
    const s = app.drawSession;
    if (!s) return;
    const d = s.cards[app.focusedDrawIndex];
    if (!d || !d.selected) return;
    d.redeemInstead = !d.redeemInstead;
    updateDrawFooterAndStates();
  });

  $("#draw-confirm-btn").addEventListener("click", finalizeDrawSession);

  $("#modal-close-btn").addEventListener("click", closeModal);
  $("#modal-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop" && e.target.dataset.locked !== "1") {
      closeModal();
    }
  });

  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      app.historyFilter = chip.dataset.filter;
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("is-active", c === chip));
      renderHistoryView();
    });
  });

  $("#open-curse-menu-btn").addEventListener("click", () => {
    switchView("menu");
    $("#incoming-curse-section").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  // Links form (Map, Sheet, Rulebook)
  $("#links-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const rawMap = $("#map-url-input").value.trim();
    const rawSheet = $("#sheet-url-input").value.trim();
    const rawRule = $("#rulebook-url-input").value.trim();
    const cleanMap = rawMap ? sanitizeHttpUrl(rawMap) : "";
    const cleanSheet = rawSheet ? sanitizeHttpUrl(rawSheet) : "";
    const cleanRule = rawRule ? sanitizeHttpUrl(rawRule) : "";
    if ((rawMap && !cleanMap) || (rawSheet && !cleanSheet) || (rawRule && !cleanRule)) {
      showToast("Enter valid http(s) URLs", { danger: true });
      return;
    }
    app.prefs.mapUrl = cleanMap;
    app.prefs.sheetUrl = cleanSheet;
    app.prefs.rulebookUrl = cleanRule;
    savePrefs(app.prefs);
    renderQuickLinks();
    showToast("Links saved");
  });

  $("#reset-links-btn").addEventListener("click", () => {
    app.prefs.mapUrl = "";
    app.prefs.sheetUrl = "";
    app.prefs.rulebookUrl = "";
    savePrefs(app.prefs);
    renderQuickLinks();
    showToast("Restored default links");
  });

  $("#apply-curse-btn").addEventListener("click", () => {
    const card = app.cardMaps.byId.get($("#incoming-curse-select").value);
    if (card) applyIncomingCurse(card);
  });

  // Manual points (explanation required)
  $("#manual-pts-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const delta = parseFloat($("#manual-pts-delta").value);
    const reason = $("#manual-pts-reason").value.trim();
    if (!Number.isFinite(delta) || delta === 0) {
      showToast("Enter a non-zero point amount", { danger: true });
      return;
    }
    if (!reason) {
      showToast("Explanation is required for manual point changes", { danger: true });
      return;
    }
    app.state.points = roundPoints(app.state.points + delta, app.deck.rules.roundPointsTo);
    addHistory("manual_pts", { title: "Manual Points", delta, note: reason, forceNote: true });
    $("#manual-pts-delta").value = "";
    $("#manual-pts-reason").value = "";
    commitState();
    showToast(`Points updated (${fmtSigned(delta)} pts)`);
  });

  // Completed challenge (+ auto-awards perm_challenge_bonus if active!)
  $("#log-challenge-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const note = $("#challenge-note").value.trim();
    app.state.challengesCompleted = (app.state.challengesCompleted || 0) + 1;
    const bonus = getChallengeBonusPoints(app.state);
    if (bonus > 0) {
      app.state.points = roundPoints(app.state.points + bonus, app.deck.rules.roundPointsTo);
    }
    const fullNote = bonus > 0
      ? (note ? `${note} (+${fmtPoints(bonus)} Frequent Rider)` : `+${fmtPoints(bonus)} Frequent Rider`)
      : note;
    addHistory("challenge", { title: `Challenge #${app.state.challengesCompleted}`, delta: bonus, note: fullNote, forceNote: Boolean(fullNote) });
    $("#challenge-note").value = "";
    commitState();
    showToast(`Logged challenge #${app.state.challengesCompleted}${bonus > 0 ? ` (+${fmtPoints(bonus)} pt)` : ""}`);
  });

  // Save / Load Code
  $("#gen-save-btn").addEventListener("click", () => {
    try {
      const includeHistory = $("#save-include-history").checked;
      const code = encodeSaveState(app.state, app.cardMaps, {
        includeHistory,
        maxHistory: app.deck.rules.maxHistoryInSaveCode ?? 64,
        isLegacyDeck: app.presetId === "test"
      });
      $("#save-code-out").value = code;
      const cleanLen = code.replace(/-/g, "").length;
      $("#save-code-stats").textContent = `${cleanLen} alphanumeric chars (${includeHistory ? "with history" : "compact"})`;
    } catch (err) {
      showToast(err.message, { danger: true });
    }
  });

  $("#copy-save-btn").addEventListener("click", async () => {
    const val = $("#save-code-out").value.trim();
    if (!val) { showToast("Generate a code first", { danger: true }); return; }
    const ok = await copyText(val);
    showToast(ok ? "Save code copied" : "Copy failed", { danger: !ok });
  });

  $("#load-save-btn").addEventListener("click", async () => {
    const input = $("#save-code-in").value.trim();
    if (!input) { showToast("Paste a save code first", { danger: true }); return; }
    try {
      // Peek first to see if save code was created under old/new deck
      let res = decodeSaveState(input, app.cardMaps);
      if (res.isLegacyDeck !== null) {
        const wanted = res.isLegacyDeck ? "test" : DEFAULT_DECK_ID;
        if (wanted !== app.presetId && !app.isCustomDeck) {
          const loaded = await fetchDeckPreset(wanted);
          app.deck = loaded.deck;
          app.presetId = loaded.presetId;
          app.cardMaps = buildCardMaps(app.deck);
          await preloadCardTemplates(app.deck);
          res = decodeSaveState(input, app.cardMaps);
        }
      }
      app.state = {
        ...res.state,
        shoe: shuffle(buildShoePool(app.deck))
      };
      for (const h of app.state.hand) {
        const i = app.state.shoe.indexOf(h.cardId);
        if (i !== -1) app.state.shoe.splice(i, 1);
      }
      app.focusedHandIndex = 0;
      renderMenuDeckTools();
      renderQuickLinks();
      commitState();
      $("#save-code-in").value = "";
      const extra = res.missingCards.length ? ` (unknown cards skipped: ${res.missingCards.join(", ")})` : "";
      showToast(`Loaded state: ${fmtPoints(app.state.points)} pts, ${app.state.hand.length} cards${extra}`);
      switchView("home");
    } catch (err) {
      showToast(err.message, { danger: true });
    }
  });

  // Appearance
  $("#theme-select").value = app.prefs.theme;
  $("#theme-select").addEventListener("change", (e) => {
    app.prefs.theme = e.target.value;
    savePrefs(app.prefs);
    applyTheme(app.prefs.theme);
    renderCardArtControls();
    renderAll();
    if (app.drawSession) renderDrawOverlay();
  });

  $("#motion-check").checked = Boolean(app.prefs.reduceMotion);
  $("#motion-check").addEventListener("change", (e) => {
    app.prefs.reduceMotion = e.target.checked;
    savePrefs(app.prefs);
    applyMotionPref();
  });

  // Card Art & Base Color controls
  $("#front-art-select").addEventListener("change", (e) => {
    app.prefs.cardFrontArt = e.target.value;
    // Reset base colors whenever switching to a different front card art
    app.prefs.categoryColors = {};
    savePrefs(app.prefs);
    renderCardArtControls();
    renderAll();
    if (app.drawSession) renderDrawOverlay();
    showToast(`Card front: ${e.target.value === "cata" ? "CATA Design" : "Default"} (colors reset)`);
  });

  $("#back-art-select").addEventListener("change", (e) => {
    app.prefs.cardBackArt = e.target.value;
    savePrefs(app.prefs);
    if (app.drawSession) renderDrawOverlay();
    showToast(`Card back: ${e.target.value === "classic" ? "Classic Grid" : "Transit 4"}`);
  });

  $("#reset-card-colors-btn").addEventListener("click", () => {
    app.prefs.categoryColors = {};
    savePrefs(app.prefs);
    renderCardArtControls();
    renderAll();
    if (app.drawSession) renderDrawOverlay();
    showToast("Card base colors reset");
  });

  // Custom deck JSON upload / export / reset
  $("#deck-file-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = saveCustomDeck(text);
      app.deck = parsed;
      app.presetId = "custom";
      app.isCustomDeck = true;
      app.cardMaps = buildCardMaps(parsed);
      app.state.shoe = shuffle(buildShoePool(parsed));
      await preloadCardTemplates(parsed);
      addHistory("deck_switch", { title: `Uploaded Deck: ${parsed.meta.name}`, delta: 0, note: "Custom JSON upload", forceNote: true });
      renderMenuDeckTools();
      renderQuickLinks();
      commitState();
      showToast(`Loaded custom deck: ${parsed.meta.name}`);
    } catch (err) {
      showToast(`Invalid deck JSON: ${err.message}`, { danger: true });
    } finally {
      e.target.value = "";
    }
  });

  $("#download-deck-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(app.deck, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${app.presetId || "deck"}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("#reset-deck-btn").addEventListener("click", async () => {
    clearCustomDeck();
    const loaded = await fetchDeckPreset(DEFAULT_DECK_ID);
    app.deck = loaded.deck;
    app.presetId = loaded.presetId;
    app.isCustomDeck = false;
    app.cardMaps = buildCardMaps(app.deck);
    app.state.shoe = shuffle(buildShoePool(app.deck));
    await preloadCardTemplates(app.deck);
    addHistory("deck_switch", { title: `Reset to ${app.deck.meta.name}`, delta: 0, note: "Reset default deck", forceNote: true });
    renderMenuDeckTools();
    renderQuickLinks();
    commitState();
    showToast(`Reverted to ${app.deck.meta.name}`);
  });

  // Manual Deck Switcher form
  $("#deck-switch-form").addEventListener("submit", (e) => {
    e.preventDefault();
    handleSwitchDeckPreset($("#deck-switch-select").value);
  });

  // Manual Add Card (with required reason)
  $("#admin-add-card-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const card = app.cardMaps.byId.get($("#admin-card-select").value);
    const reason = $("#admin-card-reason").value.trim();
    if (!card) return;
    if (!reason) {
      showToast("Explanation is required to add a card", { danger: true });
      return;
    }
    app.state.hand.push({ instanceId: uid("ci"), cardId: card.id, addedAt: Date.now() });
    addHistory("manual_card", { card, delta: 0, note: reason, forceNote: true });
    $("#admin-card-reason").value = "";
    app.focusedHandIndex = app.state.hand.length - 1;
    commitState();
    showToast(`Added ${card.name} to hand`);
  });

  // Manual Add Effect (with optional min/charge override + required reason)
  $("#admin-add-effect-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const card = app.cardMaps.byId.get($("#admin-effect-select").value);
    const reason = $("#admin-effect-reason").value.trim();
    const rawOv = $("#admin-effect-override").value.trim();
    if (!card) return;
    if (!reason) {
      showToast("Explanation is required to add an effect", { danger: true });
      return;
    }
    const ovNum = rawOv ? Number(rawOv) : null;
    const overrides = Number.isFinite(ovNum) && ovNum > 0 ? { minutes: ovNum, charges: ovNum } : null;
    const effRec = createEffectRecord(card, Date.now(), overrides);
    if (!effRec) {
      showToast("Selected card has no persistent effect", { danger: true });
      return;
    }
    pushEffectChronological(app.state, effRec);
    addHistory("manual_effect", { card, title: `Added: ${card.name}`, delta: 0, note: reason, forceNote: true });
    $("#admin-effect-override").value = "";
    $("#admin-effect-reason").value = "";
    commitState();
    if (effRec.type === "hand_slot_time" && effRec.value < 0) enforceHandLimitIfOver();
    showToast(`Added effect: ${card.name}`);
  });

  // Manual Remove Effect (with required reason)
  $("#admin-rm-effect-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const effId = $("#admin-rm-effect-select").value;
    const reason = $("#admin-rm-effect-reason").value.trim();
    if (!effId) return;
    if (!reason) {
      showToast("Explanation is required to remove an effect", { danger: true });
      return;
    }
    const eff = app.state.effects.find((x) => x.id === effId);
    if (!eff) return;
    const srcCard = app.cardMaps.byId.get(eff.sourceCardId) || null;
    app.state.effects = app.state.effects.filter((x) => x.id !== effId);
    addHistory("manual_effect", { card: srcCard, title: `Removed: ${eff.name}`, delta: 0, note: reason, forceNote: true });
    $("#admin-rm-effect-reason").value = "";
    commitState();
    showToast(`Removed effect: ${eff.name}`);
  });

  $("#reshuffle-btn").addEventListener("click", () => {
    app.state.shoe = shuffle(buildShoePool(app.deck));
    saveState(app.state);
    renderMenuDeckTools();
    showToast(`Reshuffled (${app.state.shoe.length} cards)`);
  });

  $("#reset-game-btn").addEventListener("click", () => {
    const body = document.createElement("div");
    body.className = "muted";
    body.textContent = "This clears points, hand, active effects, challenges, last played card, and history on this device.";
    openModal({
      title: "Reset Game?",
      bodyEl: body,
      actions: [
        { label: "Cancel", cls: "btn-ghost", onClick: (close) => close() },
        {
          label: "Reset Everything",
          cls: "btn-danger",
          onClick: (close) => {
            close();
            app.state = createInitialState(app.deck);
            app.focusedHandIndex = 0;
            renderMenuDeckTools();
            commitState();
            showToast("Game reset");
            switchView("home");
          }
        }
      ]
    });
  });

  if (window.matchMedia) {
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (app.prefs.theme === "system") {
        applyTheme("system");
        renderAll();
      }
    });
  }
}

// =========================================================================
// Live Timer Ticker (1s)
// =========================================================================
function startTicker() {
  if (app.tickTimer) clearInterval(app.tickTimer);
  app.tickTimer = setInterval(() => {
    const expired = pruneExpiredEffects(app.state);
    if (expired.length) {
      saveState(app.state);
      showToast(`Expired: ${expired.map((e) => e.name).join(", ")}`);
      renderAll();
      if (app.drawSession) updateDrawFooterAndStates();
      return;
    }
    if (app.state.effects.some((e) => e.expiresAt != null)) {
      renderTopStrip();
      if (app.activeView === "effects") tickEffectTimersInPlace();
    }
  }, 1000);
}

// =========================================================================
// Bootstrap
// =========================================================================
async function init() {
  app.prefs = loadPrefs();
  applyTheme(app.prefs.theme);
  applyMotionPref();

  try {
    const loaded = await loadDeckConfig();
    app.deck = loaded.deck;
    app.presetId = loaded.presetId;
    app.isCustomDeck = loaded.isCustom;
  } catch (err) {
    document.body.innerHTML = `<div style="padding:24px;font-family:system-ui;"><h2>Failed to load deck</h2><p>${escapeHtml(err.message)}</p><p>Serve via GitHub Pages or a local HTTP server (e.g. <code>python3 -m http.server</code>).</p></div>`;
    return;
  }

  app.cardMaps = buildCardMaps(app.deck);
  app.state = loadState(app.deck);
  app.drawInput.draw = app.deck.rules.defaultDrawCount ?? 3;
  app.drawInput.pick = app.deck.rules.defaultPickCount ?? 1;

  pruneExpiredEffects(app.state);
  await preloadCardTemplates(app.deck);

  app.handCarousel = new PeekCarousel($("#hand-carousel"), {
    onFocusChange: (idx) => {
      app.focusedHandIndex = idx;
      renderFocusedCardActions(idx);
    }
  });

  app.drawCarousel = new PeekCarousel($("#draw-carousel"), {
    onFocusChange: (idx) => {
      app.focusedDrawIndex = idx;
      updateDrawAltButton();
    },
    onItemClick: (idx) => toggleSelectDrawCard(idx)
  });

  bindEvents();
  renderMenuDeckTools();
  renderQuickLinks();
  renderCardArtControls();
  renderAll();
  startTicker();
}

init();
