// Main application controller for CATA Roulette IV
import { uid, clamp, roundPoints, fmtPoints, fmtSigned, fmtClock, shuffle, pickRandom, escapeHtml, copyText, showToast, sanitizeHttpUrl } from "./utils.js";
import { loadDeckConfig, saveCustomDeck, clearCustomDeck, buildCardMaps, buildShoePool, computeDeckStats } from "./config.js";
import {
  pruneExpiredEffects, isNegativeEffect, createEffectRecord, getEffectiveHandLimit,
  getPointMultiplierInfo, consumePointCardCharges, getDrawPickModifiers,
  consumeChallengePenaltyCharges, isNoPlayActive, isNoAddActive, describeEffect,
  formatEffectBadge, soonestTimerMs, getEffectPayoffCost
} from "./effects.js";
import { preloadCardTemplates, renderCardFrontSvg, renderCardBackSvg, getCategoryColor, formatDiscordMessage, formatCardNumber } from "./cards.js";
import { encodeSaveState, decodeSaveState } from "./savecode.js";
import { createInitialState, loadState, saveState, loadPrefs, savePrefs } from "./storage.js";
import { PeekCarousel } from "./ui-carousel.js";

const app = {
  deck: null,
  isCustomDeck: false,
  cardMaps: null,
  state: null,
  prefs: null,
  activeView: "home",
  historyFilter: "all",
  drawInput: { draw: 3, pick: 1, isChallenge: true },
  drawSession: null,   // { cards: [...], isChallenge, effectivePick, queueAfter: [] }
  handCarousel: null,
  drawCarousel: null,
  focusedHandIndex: 0,
  lastUndo: null,
  tickTimer: null
};

// DOM references
const $ = (sel) => document.querySelector(sel);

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

function commitState() {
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
// Modals (single reusable sheet)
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

  // Optional follow-up helper (e.g., adding a stolen card to hand)
  if (extras?.offerAddCard) {
    const hr = document.createElement("div");
    hr.style.marginTop = "14px";
    hr.style.paddingTop = "12px";
    hr.style.borderTop = "1px solid var(--border)";
    const lbl = document.createElement("div");
    lbl.className = "muted";
    lbl.style.marginBottom = "6px";
    lbl.textContent = extras.addCardPrompt || "Once opponent tells you which card you got, add it:";
    hr.appendChild(lbl);

    const sel = document.createElement("select");
    sel.className = "select";
    sel.style.marginBottom = "8px";
    const sorted = app.deck.cards.filter((c) => app.deck.categories[c.category]?.entersHand)
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    sorted.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${formatCardNumber(c)} · [${app.deck.categories[c.category].shortLabel}] ${c.name} (${c.points} pts)`;
      sel.appendChild(opt);
    });
    hr.appendChild(sel);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-secondary btn-full btn-sm";
    addBtn.textContent = "Add Selected Card to Hand";
    addBtn.addEventListener("click", () => {
      const c = app.cardMaps.byId.get(sel.value);
      if (!c) return;
      app.state.hand.push({ instanceId: uid("ci"), cardId: c.id, addedAt: Date.now() });
      addHistory("pick", { card: c, note: extras.addCardLog || "Received via effect" });
      commitState();
      showToast(`Added ${c.name} to hand`);
      addBtn.disabled = true;
      addBtn.textContent = "Added to Hand";
    });
    hr.appendChild(addBtn);
    body.appendChild(hr);
  }

  openModal({
    title: card.name,
    bodyEl: body,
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

// =========================================================================
// Card Builders
// =========================================================================
function buildCardElement(card, { faceDown = false, statusText = "", statusClass = "", shimmer = false, showBack = false } = {}) {
  const cat = app.deck.categories[card.category] || {};
  const catColor = getCategoryColor(cat, isDarkMode());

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
  front.appendChild(renderCardFrontSvg(card, app.deck, isDarkMode()));

  flip.appendChild(front);

  if (showBack || faceDown) {
    const back = document.createElement("div");
    back.className = "card-face card-face-back";
    back.appendChild(renderCardBackSvg());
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
      const c = app.cardMaps.byId.get(item.cardId);
      const cat = app.deck.categories[c.category];
      return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${cat.label}`, right: `${c.points} pts` };
    }),
    onConfirm: (keys) => {
      const dropSet = new Set(keys);
      const droppedNames = [];
      app.state.hand = app.state.hand.filter((it) => {
        if (dropSet.has(it.instanceId)) {
          const c = app.cardMaps.byId.get(it.cardId);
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

function claimDiscardPercent(cards, percent) {
  const step = app.deck.rules.roundPointsTo ?? 0.25;
  let total = 0;
  for (const c of cards) {
    const raw = (c.points * percent) / 100;
    total += roundPoints(raw, step);
  }
  if (app.deck.rules.applyMultiplierToDiscardClaims) {
    const mult = getPointMultiplierInfo(app.state, app.deck).factor;
    total = roundPoints(total * mult, step);
  }
  return roundPoints(total, step);
}

function applyImmediateEffect(card, sourceAction = "roadblock", afterDone = null) {
  const ef = card.effect || { type: "none" };
  const now = Date.now();

  // Persistent timer / charge effects
  const effRec = createEffectRecord(card, now);
  if (effRec) {
    app.state.effects.push(effRec);
    addHistory(sourceAction, { card, delta: 0, note: describeEffect(effRec, now) });
    commitState();
    showToast(`${card.name}: ${describeEffect(effRec, now)}`, { danger: sourceAction === "roadblock" || sourceAction === "curse_in" });
    if (ef.type === "hand_slot_time" && ef.delta < 0) {
      enforceHandLimitIfOver();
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

    case "discard_random_claim": {
      if (!app.state.hand.length) {
        addHistory(sourceAction, { card, delta: 0, note: "Hand empty — nothing discarded" });
        commitState();
        showToast(`${card.name}: Hand empty, no effect`);
        afterDone?.();
        return;
      }
      const victim = pickRandom(app.state.hand);
      const vc = app.cardMaps.byId.get(victim.cardId);
      const gained = claimDiscardPercent([vc], ef.percent);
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
        const droppedCards = picked.map((p) => app.cardMaps.byId.get(p.cardId));
        const gained = claimDiscardPercent(droppedCards, ef.percent);
        app.state.hand = app.state.hand.filter((h) => !dropIds.has(h.instanceId));
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        addHistory(sourceAction, { card, delta: gained, note: `Dropped ${droppedCards.map((c) => c.name).join(", ")} (${ef.percent}%)` });
        commitState();
        showToast(`${card.name}: Dropped ${dropCount} card${dropCount === 1 ? "" : "s"} (${fmtSigned(gained)} pts)`, { danger: true });
        afterDone?.();
        return;
      }

      // Curse or manual half-discard: let player choose which cards drop
      showCardPickerModal({
        title: card.name,
        subtitle: `Discard ${dropCount} card${dropCount === 1 ? "" : "s"} and claim ${ef.percent}% of their point value.`,
        locked: true,
        minSelect: dropCount,
        maxSelect: dropCount,
        confirmLabel: "Discard & Claim",
        items: app.state.hand.map((item) => {
          const c = app.cardMaps.byId.get(item.cardId);
          return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${app.deck.categories[c.category].label}`, right: `${c.points} pts` };
        }),
        onConfirm: (keys) => {
          const dropIds = new Set(keys);
          const droppedCards = app.state.hand.filter((h) => dropIds.has(h.instanceId)).map((h) => app.cardMaps.byId.get(h.cardId));
          const gained = claimDiscardPercent(droppedCards, ef.percent);
          app.state.hand = app.state.hand.filter((h) => !dropIds.has(h.instanceId));
          app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
          addHistory(sourceAction, { card, delta: gained, note: `Dropped ${droppedCards.map((c) => c.name).join(", ")} (${ef.percent}%)` });
          commitState();
          showToast(`${card.name}: Claimed ${fmtSigned(gained)} pts`);
          afterDone?.();
        }
      });
      return;
    }

    case "discard_choice_claim": {
      if (!app.state.hand.length) {
        addHistory(sourceAction, { card, delta: 0, note: "Hand empty — bonus draw 1" });
        commitState();
        showToast(`${card.name}: Hand empty — drawing 1 card`);
        if (ef.emptyDraw) {
          setTimeout(() => startDrawSession(ef.emptyDraw, ef.emptyDraw, false), 150);
        }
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
          const c = app.cardMaps.byId.get(item.cardId);
          return {
            key: item.instanceId,
            label: c.name,
            sub: `${formatCardNumber(c)} · ${app.deck.categories[c.category].label}`,
            right: `+${fmtPoints(claimDiscardPercent([c], ef.percent))} pts`
          };
        }),
        onConfirm: ([key]) => {
          const item = app.state.hand.find((h) => h.instanceId === key);
          if (!item) return;
          const vc = app.cardMaps.byId.get(item.cardId);
          const gained = claimDiscardPercent([vc], ef.percent);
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
          const c = app.cardMaps.byId.get(item.cardId);
          return { key: item.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${app.deck.categories[c.category].label}`, right: `${c.points} pts` };
        }),
        onConfirm: ([key]) => {
          const item = app.state.hand.find((h) => h.instanceId === key);
          const vc = app.cardMaps.byId.get(item.cardId);
          app.state.hand = app.state.hand.filter((h) => h.instanceId !== key);
          addHistory(sourceAction, { card, delta: 0, note: `Sent ${vc.name} in swap` });
          commitState();
          showDiscordModal(card, `Sending: ${vc.name} (${vc.points} pts) — awaiting random opponent card.`, {
            subtitle: "Boost resolved locally. Optionally add the opponent's card:",
            offerAddCard: true,
            addCardPrompt: "Add the random card received from your opponent:",
            addCardLog: "Received via Blind Swap"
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
// Hand Actions: Redeem, Play, Copy Discord, Discard
// =========================================================================
function redeemHandCard(index) {
  const item = app.state.hand[index];
  if (!item) return;
  const card = app.cardMaps.byId.get(item.cardId);
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const gained = roundPoints(card.points * mult.factor, app.deck.rules.roundPointsTo);

  app.state.hand.splice(index, 1);
  app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
  const chargesUsed = consumePointCardCharges(app.state);

  const note = mult.factor !== 1 ? `Multiplier ${mult.label}${chargesUsed ? ` (${chargesUsed} charge used)` : ""}` : "";
  addHistory("redeem", { card, delta: gained, note });
  app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
  commitState();
  showToast(`Redeemed ${card.name} (${fmtSigned(gained)} pts)`);
}

function discardHandCard(index) {
  const item = app.state.hand[index];
  if (!item) return;
  const card = app.cardMaps.byId.get(item.cardId);

  const snapshot = { item, index, ptsBefore: app.state.points };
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
  const card = app.cardMaps.byId.get(item.cardId);
  const cat = app.deck.categories[card.category];
  if (!cat?.playable) return;
  if (isNoPlayActive(app.state)) {
    showToast("Playing cards is currently blocked", { danger: true });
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
        return {
          key: e.id,
          label: e.name,
          sub: `${num}${describeEffect(e)}`,
          right: formatEffectBadge(e)
        };
      }),
      onConfirm: ([effId]) => {
        const target = app.state.effects.find((e) => e.id === effId);
        app.state.effects = app.state.effects.filter((e) => e.id !== effId);
        app.state.hand.splice(index, 1);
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
    addHistory("nullify", { card, delta: 0, note: `Removed ${negs.length} negative effect(s)` });
    commitState();
    showDiscordModal(card, `Cleared ${negs.length} active curse/roadblock effect${negs.length === 1 ? "" : "s"}.`);
    return;
  }

  // Steal from opponent (Powerup)
  if (ef.type === "steal_opponent") {
    app.state.hand.splice(index, 1);
    addHistory("play", { card, delta: 0, note: ef.mode === "choice" ? "Stolen choice card" : "Stolen random card" });
    commitState();
    showDiscordModal(card, ef.mode === "choice" ? "Choose 1 card from target team's hand." : "Target team hands over 1 random card.", {
      offerAddCard: true,
      addCardPrompt: "Once resolved in Discord, add the stolen card to your hand:",
      addCardLog: `Stolen via ${card.name}`
    });
    return;
  }

  // Gambit: Coin flip double or nothing
  if (ef.type === "coin_flip_points") {
    const won = Math.random() >= 0.5;
    const gained = won ? roundPoints(card.points * (ef.multiplier || 2), app.deck.rules.roundPointsTo) : 0;
    app.state.hand.splice(index, 1);
    app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
    const note = won ? `Heads — won ${fmtPoints(gained)} pts` : "Tails — 0 pts";
    addHistory("play", { card, delta: gained, note });
    commitState();
    showDiscordModal(card, note);
    return;
  }

  // Gambit: Gift a card from hand to opponent for 125% value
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
        const c = app.cardMaps.byId.get(it.cardId);
        return {
          key: it.instanceId,
          label: c.name,
          sub: `${formatCardNumber(c)} · ${app.deck.categories[c.category].label}`,
          right: `+${fmtPoints(claimDiscardPercent([c], ef.percent))} pts`
        };
      }),
      onConfirm: ([giftKey]) => {
        const giftItem = app.state.hand.find((h) => h.instanceId === giftKey);
        const gc = app.cardMaps.byId.get(giftItem.cardId);
        const gained = claimDiscardPercent([gc], ef.percent);
        app.state.hand = app.state.hand.filter((h) => h.instanceId !== item.instanceId && h.instanceId !== giftKey);
        app.state.points = roundPoints(app.state.points + gained, app.deck.rules.roundPointsTo);
        const note = `Transferred ${gc.name} (${gc.points} pts) — claimed ${fmtPoints(gained)} pts`;
        addHistory("play", { card, delta: gained, note });
        commitState();
        showDiscordModal(card, note);
      }
    });
    return;
  }

  // Gambit: Refresh hand (discard N chosen cards, immediately redraw N)
  if (ef.type === "refresh_hand_choice") {
    const others = app.state.hand.filter((_, i) => i !== index);
    if (!others.length) {
      app.state.hand.splice(index, 1);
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
        const c = app.cardMaps.byId.get(it.cardId);
        return { key: it.instanceId, label: c.name, sub: `${formatCardNumber(c)} · ${app.deck.categories[c.category].label}`, right: `${c.points} pts` };
      }),
      onConfirm: (keys) => {
        const dropSet = new Set(keys);
        const dropped = app.state.hand.filter((h) => dropSet.has(h.instanceId)).map((h) => app.cardMaps.byId.get(h.cardId));
        app.state.hand = app.state.hand.filter((h) => h.instanceId !== item.instanceId && !dropSet.has(h.instanceId));
        addHistory("play", { card, delta: 0, note: `Swapped ${dropped.length} card(s) for fresh draws` });
        commitState();
        showToast(`Drawing ${dropped.length} replacement card${dropped.length === 1 ? "" : "s"}`);
        startDrawSession(dropped.length, dropped.length, false);
      }
    });
    return;
  }

  // Standard self-buff Powerup (timer / charges)
  const effRec = createEffectRecord(card);
  app.state.hand.splice(index, 1);
  if (effRec) {
    app.state.effects.push(effRec);
    addHistory("play", { card, delta: 0, note: describeEffect(effRec) });
  } else {
    // Curses sent to another team
    addHistory("play", { card, delta: 0, note: cat.target === "opponent" ? "Sent to opponent" : "" });
  }
  app.focusedHandIndex = Math.max(0, Math.min(index, app.state.hand.length - 1));
  commitState();
  showDiscordModal(card, effRec ? `Active: ${describeEffect(effRec)}` : "");
}

// =========================================================================
// Draw Session (carousel of face-down cards -> flip w/ shimmer -> pick)
// =========================================================================
function startDrawSession(baseDraw, basePick, isChallenge = true) {
  pruneExpiredEffects(app.state);
  const mods = getDrawPickModifiers(app.state, isChallenge);
  const effDraw = Math.max(0, baseDraw + mods.drawDelta);
  const effPick = mods.pickUnlimited ? Infinity : Math.max(0, basePick + mods.pickDelta);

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
      roadblockTriggered: false
    });
  }

  addHistory("draw", {
    delta: 0,
    title: `Drew ${drawnCards.length} card${drawnCards.length === 1 ? "" : "s"}`,
    note: isChallenge ? `Challenge · pick ${effPick === Infinity ? "any" : effPick}` : `Bonus draw · pick ${effPick === Infinity ? "any" : effPick}`
  });
  saveState(app.state);

  app.drawSession = {
    cards: drawnCards,
    isChallenge,
    effectivePick: effPick,
    noAddBlocked: mods.noAdd
  };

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
  $("#draw-confirm-btn").disabled = requireFlip && unflipped > 0;

  const mult = getPointMultiplierInfo(app.state, app.deck);

  // Update slide overlays without rebuilding carousel DOM
  s.cards.forEach((d, idx) => {
    const slide = app.drawCarousel.slides[idx];
    if (!slide) return;
    const frame = slide.querySelector(".card-frame");
    if (!frame) return;
    const cat = app.deck.categories[d.card.category];
    const isInstantPts = cat.instantOnPick && d.card.effect?.type === "none";
    const isBoost = cat.instantOnPick && !isInstantPts;
    const instantPtsVal = roundPoints(d.card.points * mult.factor, app.deck.rules.roundPointsTo);

    frame.classList.toggle("is-selected", d.selected);
    if (d.selected) {
      frame.dataset.selectedKind = isBoost ? "boost" : (isInstantPts ? "points" : "hand");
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
      tag.textContent = "Triggered";
      tag.className = "card-status-tag is-roadblock";
    } else if (d.selected && isInstantPts) {
      tag.textContent = `Redeem +${fmtPoints(instantPtsVal)}`;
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
      tag.textContent = `Tap to pick (+${fmtPoints(instantPtsVal)})`;
      tag.className = "card-status-tag";
    } else if (isBoost) {
      tag.textContent = "Tap to pick (Boost)";
      tag.className = "card-status-tag";
    } else {
      tag.textContent = "Tap to pick";
      tag.className = "card-status-tag";
    }
  });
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
    // Roadblock triggers immediately upon flipping!
    d.roadblockTriggered = true;
    applyImmediateEffect(d.card, "roadblock");
  }
  updateDrawFooterAndStates();
}

function toggleSelectDrawCard(idx) {
  const s = app.drawSession;
  if (!s) return;
  const d = s.cards[idx];
  if (!d) return;

  if (!d.flipped) {
    flipDrawCard(idx);
    return;
  }

  const cat = app.deck.categories[d.card.category];
  if (cat.instantOnDraw || d.roadblockTriggered) {
    showToast("Roadblocks trigger automatically and cannot be picked", { danger: true });
    return;
  }

  if (d.selected) {
    d.selected = false;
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
  const note = mult.factor !== 1
    ? `Instant · Multiplier ${mult.label}${chargesUsed ? ` (${chargesUsed} charge used)` : ""}`
    : "Instant";
  addHistory("redeem", { card, delta: gained, note });
  commitState();
  showToast(`Redeemed ${card.name} (${fmtSigned(gained)} pts)`);
}

function finalizeDrawSession() {
  const s = app.drawSession;
  if (!s) return;

  const pickedBoosts = [];
  const pickedInstantPoints = [];
  let addedToHand = 0;

  for (const d of s.cards) {
    if (!d.selected) continue;
    const cat = app.deck.categories[d.card.category];
    if (cat.instantOnPick) {
      if (d.card.effect?.type === "none") {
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

  // Execute instant Boosts first (so any multiplier boosts apply), then instant point cards
  const runNext = () => {
    const nextBoost = pickedBoosts.shift();
    if (nextBoost) {
      applyImmediateEffect(nextBoost, "boost", runNext);
      return;
    }
    pickedInstantPoints.forEach((card) => redeemInstantCard(card));
  };
  runNext();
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
  // Compact active restriction / buff chips directly above carousel only when active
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

  // Hand Carousel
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
    const slides = app.state.hand.map((item) => {
      const card = app.cardMaps.byId.get(item.cardId);
      return buildCardElement(card, { shimmer: false, showBack: false });
    });
    const clampedIdx = Math.max(0, Math.min(slides.length - 1, app.focusedHandIndex));
    app.focusedHandIndex = clampedIdx;
    app.handCarousel.setSlides(slides, clampedIdx);
    renderFocusedCardActions(clampedIdx);
  }

  // Draw/Pick Steppers with live effect delta preview
  const mods = getDrawPickModifiers(app.state, app.drawInput.isChallenge);
  const effDraw = Math.max(0, app.drawInput.draw + mods.drawDelta);
  const effPick = mods.pickUnlimited ? Infinity : Math.max(0, app.drawInput.pick + mods.pickDelta);

  $("#draw-val").textContent = String(app.drawInput.draw);
  $("#pick-val").textContent = String(app.drawInput.pick);
  $("#challenge-check").checked = app.drawInput.isChallenge;

  const dMod = $("#draw-mod-label");
  if (mods.drawDelta !== 0) {
    dMod.textContent = `→ ${effDraw}`;
    dMod.className = `stepper-mod ${mods.drawDelta > 0 ? "" : "is-bad"}`;
  } else {
    dMod.textContent = "";
  }

  const pMod = $("#pick-mod-label");
  if (mods.pickUnlimited) {
    pMod.textContent = "→ ANY";
    pMod.className = "stepper-mod is-purple";
  } else if (mods.pickDelta !== 0) {
    pMod.textContent = `→ ${effPick}`;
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
  const card = app.cardMaps.byId.get(item.cardId);
  if (!card) return;
  const cat = app.deck.categories[card.category] || {};
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const redeemedVal = roundPoints(card.points * mult.factor, app.deck.rules.roundPointsTo);
  const noPlay = isNoPlayActive(app.state);

  // Redeem for points
  const redeemBtn = document.createElement("button");
  redeemBtn.type = "button";
  redeemBtn.className = "btn btn-primary btn-sm";
  redeemBtn.textContent = mult.factor !== 1 ? `Redeem +${fmtPoints(redeemedVal)} (${mult.label})` : `Redeem +${fmtPoints(redeemedVal)}`;
  redeemBtn.addEventListener("click", () => redeemHandCard(idx));
  wrap.appendChild(redeemBtn);

  // Play effect (when card has effect)
  if (cat.playable) {
    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.disabled = noPlay;
    playBtn.textContent = noPlay ? "Locked" : "Play Effect";
    playBtn.addEventListener("click", () => playHandCard(idx));
    wrap.appendChild(playBtn);
  }

  // Copy formatted Discord message (only for hand cards that require it)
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

  // Discard (0 pts, with Undo toast)
  const discBtn = document.createElement("button");
  discBtn.type = "button";
  discBtn.className = "btn btn-danger btn-sm";
  discBtn.textContent = "Discard";
  discBtn.addEventListener("click", () => discardHandCard(idx));
  wrap.appendChild(discBtn);
}

function confirmPayOffEffect(effId) {
  const eff = app.state.effects.find((e) => e.id === effId);
  if (!eff || !isNegativeEffect(eff)) return;
  const cost = getEffectPayoffCost(eff, app.cardMaps, app.deck);
  const allowDebt = Boolean(app.deck.rules.allowPayoffNegativePoints);
  if (!allowDebt && app.state.points < cost) {
    showToast(`Need ${fmtPoints(cost)} pts to pay off (you have ${fmtPoints(app.state.points)})`, { danger: true });
    return;
  }

  const afterPts = roundPoints(app.state.points - cost, app.deck.rules.roundPointsTo);
  const body = document.createElement("div");
  body.innerHTML = `
    <p style="margin:0 0 8px;">Remove <strong>${escapeHtml(eff.name)}</strong> immediately for <strong style="color:var(--danger);">${fmtPoints(cost)} pts</strong>?</p>
    <div class="code-meta">Points: ${fmtPoints(app.state.points)} → ${fmtPoints(afterPts)}</div>
  `;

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
          if (!stillThere) {
            showToast("Effect already ended");
            renderAll();
            return;
          }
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

function renderEffectsView() {
  const mult = getPointMultiplierInfo(app.state, app.deck);
  const limit = getEffectiveHandLimit(app.state, app.deck);
  $("#eff-mult-stat").textContent = mult.label;
  $("#eff-hand-stat").textContent = `${app.state.hand.length}/${limit}`;
  $("#eff-chal-stat").textContent = String(app.state.challengesCompleted || 0);

  const list = $("#effects-list");
  list.innerHTML = "";
  const now = Date.now();
  if (!app.state.effects.length) {
    list.innerHTML = `<div class="empty-state">No active buffs, roadblocks, or curses.</div>`;
    return;
  }

  const allowDebt = Boolean(app.deck.rules.allowPayoffNegativePoints);

  app.state.effects.forEach((eff) => {
    const bad = isNegativeEffect(eff);
    const srcCard = app.cardMaps.byId.get(eff.sourceCardId);
    const numTxt = srcCard ? `${formatCardNumber(srcCard)} · ` : "";
    const row = document.createElement("div");
    row.className = "effect-row";

    const info = document.createElement("div");
    info.className = "effect-info";
    info.innerHTML = `
      <div class="effect-name">
        <span class="effect-tag ${bad ? "is-bad" : "is-good"}">${bad ? "Debuff" : "Buff"}</span>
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

    if (bad) {
      const cost = getEffectPayoffCost(eff, app.cardMaps, app.deck);
      const canAfford = allowDebt || app.state.points >= cost;
      const payBtn = document.createElement("button");
      payBtn.type = "button";
      payBtn.className = "btn-payoff";
      payBtn.disabled = !canAfford;
      payBtn.textContent = `Pay Off (${fmtPoints(cost)})`;
      payBtn.title = canAfford ? `Remove immediately for ${fmtPoints(cost)} pts` : `Need ${fmtPoints(cost)} pts (have ${fmtPoints(app.state.points)})`;
      payBtn.addEventListener("click", () => confirmPayOffEffect(eff.id));
      right.appendChild(payBtn);
    }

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
    if (filter === "manual") return h.action === "manual_pts" || h.action === "challenge";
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
    challenge: "Challenge", nullify: "Nullify", payoff: "Paid Off", other: "Event"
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

function renderMenuDeckTools() {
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
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
    .forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${formatCardNumber(c)} · [${app.deck.categories[c.category].shortLabel}] ${c.name} (${c.points} pts)`;
      adminSel.appendChild(opt);
    });

  // Deck stats table
  const stats = computeDeckStats(app.deck);
  $("#deck-meta-line").textContent =
    `${app.deck.meta.name} (${app.isCustomDeck ? "custom JSON" : "deck.json"}) · ${stats.total} cards · median ${fmtPoints(stats.median)} pts · mean ${stats.mean.toFixed(2)} pts · ${app.state.shoe.length} left in shoe`;

  const tbody = $("#deck-stats-body");
  tbody.innerHTML = "";
  Object.entries(app.deck.categories).forEach(([key, cat]) => {
    const cnt = stats.byCat[key] || 0;
    const pct = stats.total ? ((cnt / stats.total) * 100).toFixed(1) : "0.0";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(cat.label)}</td>
      <td class="num">${cnt}</td>
      <td class="num">${pct}%</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderQuickLinks() {
  const linksCfg = app.deck?.links || {};
  const mapUrl = sanitizeHttpUrl(app.prefs.mapUrl || linksCfg.mapUrl || "");
  const sheetUrl = sanitizeHttpUrl(app.prefs.sheetUrl || linksCfg.sheetUrl || "");

  const mapBtn = $("#map-link-btn");
  mapBtn.textContent = linksCfg.mapLabel || "Transit Map";
  if (mapUrl) {
    mapBtn.href = mapUrl;
    mapBtn.classList.remove("is-disabled");
    mapBtn.removeAttribute("aria-disabled");
  } else {
    mapBtn.removeAttribute("href");
    mapBtn.classList.add("is-disabled");
    mapBtn.setAttribute("aria-disabled", "true");
  }

  const sheetBtn = $("#sheet-link-btn");
  sheetBtn.textContent = linksCfg.sheetLabel || "Point Entry Sheet";
  if (sheetUrl) {
    sheetBtn.href = sheetUrl;
    sheetBtn.classList.remove("is-disabled");
    sheetBtn.removeAttribute("aria-disabled");
  } else {
    sheetBtn.removeAttribute("href");
    sheetBtn.classList.add("is-disabled");
    sheetBtn.setAttribute("aria-disabled", "true");
  }

  $("#map-url-input").value = app.prefs.mapUrl || "";
  $("#sheet-url-input").value = app.prefs.sheetUrl || "";
}

function renderAll() {
  renderTopStrip();
  renderHomeView();
  renderEffectsView();
  renderHistoryView();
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
}

// =========================================================================
// Event Wiring
// =========================================================================
function bindEvents() {
  // Bottom navigation
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.nav));
  });

  // Top bar shortcuts
  $("#effects-pill").addEventListener("click", () => switchView("effects"));
  $("#hand-limit-pill").addEventListener("click", () => switchView("home"));

  // Draw / Pick steppers
  $("#draw-dec").addEventListener("click", () => { app.drawInput.draw = clamp(app.drawInput.draw - 1, 0, 15); renderHomeView(); });
  $("#draw-inc").addEventListener("click", () => { app.drawInput.draw = clamp(app.drawInput.draw + 1, 0, 15); renderHomeView(); });
  $("#pick-dec").addEventListener("click", () => { app.drawInput.pick = clamp(app.drawInput.pick - 1, 0, 15); renderHomeView(); });
  $("#pick-inc").addEventListener("click", () => { app.drawInput.pick = clamp(app.drawInput.pick + 1, 0, 15); renderHomeView(); });
  $("#challenge-check").addEventListener("change", (e) => { app.drawInput.isChallenge = e.target.checked; renderHomeView(); });

  $("#draw-btn").addEventListener("click", () => {
    startDrawSession(app.drawInput.draw, app.drawInput.pick, app.drawInput.isChallenge);
  });

  // Draw overlay actions
  $("#draw-reveal-all-btn").addEventListener("click", () => {
    if (!app.drawSession) return;
    app.drawSession.cards.forEach((d, idx) => {
      if (!d.flipped) flipDrawCard(idx);
    });
  });

  $("#draw-confirm-btn").addEventListener("click", finalizeDrawSession);

  // Modal close
  $("#modal-close-btn").addEventListener("click", closeModal);
  $("#modal-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop" && e.target.dataset.locked !== "1") {
      closeModal();
    }
  });

  // History filters
  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      app.historyFilter = chip.dataset.filter;
      document.querySelectorAll(".filter-chip").forEach((c) => c.classList.toggle("is-active", c === chip));
      renderHistoryView();
    });
  });

  // Shortcut inside Effects view to apply incoming curse
  $("#open-curse-menu-btn").addEventListener("click", () => {
    switchView("menu");
    $("#incoming-curse-section").scrollIntoView({ behavior: "smooth", block: "center" });
  });

  // Quick Links form (Google Maps & Google Sheet URLs)
  $("#links-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const rawMap = $("#map-url-input").value.trim();
    const rawSheet = $("#sheet-url-input").value.trim();
    const cleanMap = rawMap ? sanitizeHttpUrl(rawMap) : "";
    const cleanSheet = rawSheet ? sanitizeHttpUrl(rawSheet) : "";
    if (rawMap && !cleanMap) {
      showToast("Enter a valid http(s) Google Maps URL", { danger: true });
      return;
    }
    if (rawSheet && !cleanSheet) {
      showToast("Enter a valid http(s) Google Sheet URL", { danger: true });
      return;
    }
    app.prefs.mapUrl = cleanMap;
    app.prefs.sheetUrl = cleanSheet;
    savePrefs(app.prefs);
    renderQuickLinks();
    showToast("Links saved");
  });

  $("#reset-links-btn").addEventListener("click", () => {
    app.prefs.mapUrl = "";
    app.prefs.sheetUrl = "";
    savePrefs(app.prefs);
    renderQuickLinks();
    showToast("Cleared custom link overrides");
  });

  // Incoming Curse apply
  $("#apply-curse-btn").addEventListener("click", () => {
    const id = $("#incoming-curse-select").value;
    const card = app.cardMaps.byId.get(id);
    if (!card) return;
    applyImmediateEffect(card, "curse_in");
  });

  // Manual points modification (explanation required!)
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

  // Manual Challenge tracker
  $("#log-challenge-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const note = $("#challenge-note").value.trim();
    app.state.challengesCompleted = (app.state.challengesCompleted || 0) + 1;
    addHistory("challenge", { title: `Challenge #${app.state.challengesCompleted}`, delta: 0, note, forceNote: Boolean(note) });
    $("#challenge-note").value = "";
    commitState();
    showToast(`Logged challenge #${app.state.challengesCompleted}`);
  });

  // Save / Load Code
  $("#gen-save-btn").addEventListener("click", () => {
    try {
      const includeHistory = $("#save-include-history").checked;
      const code = encodeSaveState(app.state, app.cardMaps, {
        includeHistory,
        maxHistory: app.deck.rules.maxHistoryInSaveCode ?? 64
      });
      $("#save-code-out").value = code;
      const cleanLen = code.replace(/-/g, "").length;
      $("#save-code-stats").textContent = `${cleanLen} alphanumeric chars (${includeHistory ? "with history" : "compact snapshot"})`;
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

  $("#load-save-btn").addEventListener("click", () => {
    const input = $("#save-code-in").value.trim();
    if (!input) { showToast("Paste a save code first", { danger: true }); return; }
    try {
      const res = decodeSaveState(input, app.cardMaps);
      app.state = {
        ...res.state,
        shoe: shuffle(buildShoePool(app.deck))
      };
      // Remove cards currently in hand from shoe so duplicates aren't skewed
      for (const h of app.state.hand) {
        const i = app.state.shoe.indexOf(h.cardId);
        if (i !== -1) app.state.shoe.splice(i, 1);
      }
      app.focusedHandIndex = 0;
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
    renderAll();
    if (app.drawSession) renderDrawOverlay();
  });

  $("#motion-check").checked = Boolean(app.prefs.reduceMotion);
  $("#motion-check").addEventListener("change", (e) => {
    app.prefs.reduceMotion = e.target.checked;
    savePrefs(app.prefs);
    applyMotionPref();
  });

  // Custom deck JSON upload / download / reset
  $("#deck-file-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = saveCustomDeck(text);
      app.deck = parsed;
      app.isCustomDeck = true;
      app.cardMaps = buildCardMaps(parsed);
      app.state.shoe = shuffle(buildShoePool(parsed));
      await preloadCardTemplates(parsed);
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
    a.download = "deck.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $("#reset-deck-btn").addEventListener("click", async () => {
    clearCustomDeck();
    const { deck, isCustom } = await loadDeckConfig();
    app.deck = deck;
    app.isCustomDeck = isCustom;
    app.cardMaps = buildCardMaps(deck);
    app.state.shoe = shuffle(buildShoePool(deck));
    await preloadCardTemplates(deck);
    renderMenuDeckTools();
    renderQuickLinks();
    commitState();
    showToast("Reverted to data/deck.json");
  });

  // Admin: add specific card to hand
  $("#admin-add-card-btn").addEventListener("click", () => {
    const card = app.cardMaps.byId.get($("#admin-card-select").value);
    if (!card) return;
    app.state.hand.push({ instanceId: uid("ci"), cardId: card.id, addedAt: Date.now() });
    addHistory("other", { card, delta: 0, note: "Added manually", forceNote: true });
    app.focusedHandIndex = app.state.hand.length - 1;
    commitState();
    showToast(`Added ${card.name} to hand`);
  });

  $("#reshuffle-btn").addEventListener("click", () => {
    app.state.shoe = shuffle(buildShoePool(app.deck));
    saveState(app.state);
    renderMenuDeckTools();
    showToast(`Reshuffled (${app.state.shoe.length} cards)`);
  });

  // Reset Game (confirm modal)
  $("#reset-game-btn").addEventListener("click", () => {
    const body = document.createElement("div");
    body.className = "muted";
    body.textContent = "This clears points, hand, active effects, challenges, and history on this device.";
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

  // Listen to OS dark mode changes when set to system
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
    onItemClick: (idx) => toggleSelectDrawCard(idx)
  });

  bindEvents();
  renderMenuDeckTools();
  renderQuickLinks();
  renderAll();
  startTicker();
}

init();
