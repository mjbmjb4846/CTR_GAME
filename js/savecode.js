// Compact, case-insensitive alphanumeric save-code codec (Crockford Base32 + CRC-16/CCITT)
// Encodes format v2 (with deck flag, pending payloads, effect order, lastPlayedCard); decodes both v1 & v2.
import { CODE_TO_EFFECT_TYPE, EFFECT_TYPE_CODES, sortEffectsChronologically } from "./effects.js";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DECODE_MAP = {};
for (let i = 0; i < ALPHABET.length; i++) {
  DECODE_MAP[ALPHABET[i]] = i;
}
DECODE_MAP["O"] = 0;
DECODE_MAP["I"] = 1;
DECODE_MAP["L"] = 1;

const FORMAT_VERSION = 2;

// Exactly 16 history action codes (4 bits: 0..15)
const HIST_ACTIONS = [
  "draw",
  "pick",
  "redeem",
  "play",
  "discard",
  "roadblock",
  "boost",
  "curse_in",
  "manual_pts",
  "challenge",
  "nullify",
  "other",
  "payoff",
  "manual_effect",
  "manual_card",
  "deck_switch"
];
const HIST_ACTION_TO_CODE = Object.fromEntries(HIST_ACTIONS.map((a, i) => [a, i]));

function crc16(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x8000) crc = ((crc << 1) ^ 0x1021) & 0xffff;
      else crc = (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function encodeBase32(bytes) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeBase32(input) {
  const clean = String(input || "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
  if (!clean.length) throw new Error("Save code is empty.");

  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const idx = DECODE_MAP[ch];
    if (idx === undefined) {
      throw new Error(`Invalid character "${ch}" in save code.`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function groupSaveCode(raw, groupSize = 4) {
  const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const parts = [];
  for (let i = 0; i < clean.length; i += groupSize) {
    parts.push(clean.slice(i, i + groupSize));
  }
  return parts.join("-");
}

class ByteWriter {
  constructor() {
    this.buf = [];
  }
  u8(v) { this.buf.push(v & 0xff); }
  i8(v) { this.buf.push((v < 0 ? 256 + v : v) & 0xff); }
  u16(v) { this.u8(v >>> 8); this.u8(v); }
  i16(v) {
    const c = Math.max(-32768, Math.min(32767, Math.round(v)));
    this.u16(c < 0 ? 65536 + c : c);
  }
  u32(v) { this.u8(v >>> 24); this.u8(v >>> 16); this.u8(v >>> 8); this.u8(v); }
  i32(v) {
    const c = Math.max(-2147483648, Math.min(2147483647, Math.round(v)));
    this.u32(c >>> 0);
  }
  str(s, maxLen = 200) {
    const bytes = new TextEncoder().encode(String(s || "")).slice(0, maxLen);
    this.u8(bytes.length);
    for (const b of bytes) this.u8(b);
  }
  bytes() { return new Uint8Array(this.buf); }
}

class ByteReader {
  constructor(arr) {
    this.arr = arr;
    this.pos = 0;
  }
  ensure(n) {
    if (this.pos + n > this.arr.length) throw new Error("Save code is truncated.");
  }
  u8() { this.ensure(1); return this.arr[this.pos++]; }
  i8() { const v = this.u8(); return v >= 128 ? v - 256 : v; }
  u16() { this.ensure(2); const v = (this.arr[this.pos] << 8) | this.arr[this.pos + 1]; this.pos += 2; return v; }
  i16() { const v = this.u16(); return v >= 32768 ? v - 65536 : v; }
  u32() {
    this.ensure(4);
    const v = ((this.arr[this.pos] << 24) >>> 0) + (this.arr[this.pos + 1] << 16) + (this.arr[this.pos + 2] << 8) + this.arr[this.pos + 3];
    this.pos += 4;
    return v >>> 0;
  }
  i32() { const v = this.u32(); return v >= 0x80000000 ? v - 0x100000000 : v; }
  str() {
    const len = this.u8();
    this.ensure(len);
    const slice = this.arr.slice(this.pos, this.pos + len);
    this.pos += len;
    return new TextDecoder().decode(slice);
  }
}

export function encodeSaveState(state, cardMaps, options = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const includeHistory = options.includeHistory ?? true;
  const maxHist = options.maxHistory ?? 64;
  const isLegacyDeck = Boolean(options.isLegacyDeck);
  const hasLastCard = Boolean(state.lastPlayedCard && Number.isFinite(state.lastPlayedCard.points));
  const w = new ByteWriter();

  // Header
  w.u8(FORMAT_VERSION);
  const flags =
    (includeHistory ? 0x01 : 0x00) |
    (isLegacyDeck ? 0x02 : 0x00) |
    (hasLastCard ? 0x04 : 0x00);
  w.u8(flags);
  w.i32(Math.round((state.points || 0) * 100));
  w.u32(nowSec);
  w.u16(Math.min(65535, state.challengesCompleted || 0));
  w.i8(Math.max(-128, Math.min(127, state.permHandBonus || 0)));

  if (hasLastCard) {
    const lc = state.lastPlayedCard;
    const cardObj = cardMaps.byId.get(lc.cardId);
    if (cardObj && cardObj.code <= 254) {
      w.u8(cardObj.code);
    } else {
      w.u8(255);
      w.str(lc.name || lc.cardId || "", 60);
    }
    w.i16(Math.round((lc.points || 0) * 100));
  }

  // Hand
  const hand = (state.hand || []).slice(0, 255);
  w.u8(hand.length);
  for (const item of hand) {
    const card = cardMaps.byId.get(item.cardId);
    if (card && card.code >= 0 && card.code <= 254) {
      w.u8(card.code);
    } else {
      w.u8(255);
      w.str(item.cardId);
    }
  }

  // Active & pending effects in exact chronological order
  const nowMs = nowSec * 1000;
  const activeEff = sortEffectsChronologically((state.effects || []).slice()).filter(
    (e) =>
      EFFECT_TYPE_CODES[e.type] !== undefined &&
      (e.expiresAt == null || e.expiresAt > nowMs) &&
      (e.charges == null || e.charges > 0)
  ).slice(0, 255);

  w.u8(activeEff.length);
  for (const eff of activeEff) {
    w.u8(EFFECT_TYPE_CODES[eff.type]);
    let efFlags = 0;
    if (eff.expiresAt != null) efFlags |= 0x01;
    if (eff.charges != null) efFlags |= 0x02;
    if (eff.polarity === "bad") efFlags |= 0x04;
    if (eff.secondaryValue != null) efFlags |= 0x08;
    if (eff.polarity === "pending") efFlags |= 0x10;
    if (eff.note) efFlags |= 0x20;
    w.u8(efFlags);

    const card = cardMaps.byId.get(eff.sourceCardId);
    if (card && card.code <= 254) {
      w.u8(card.code);
    } else {
      w.u8(255);
      w.str(eff.sourceCardId || "", 60);
    }

    w.i16(Math.round((eff.value ?? 0) * 100));
    if (efFlags & 0x08) w.i8(Math.round(eff.secondaryValue ?? 0));
    if (efFlags & 0x01) {
      const remSec = Math.max(0, Math.min(65535, Math.ceil((eff.expiresAt - nowMs) / 1000)));
      w.u16(remSec);
    }
    if (efFlags & 0x02) w.u8(Math.max(0, Math.min(255, eff.charges ?? 0)));
    if (efFlags & 0x20) w.str(eff.note, 240);
  }

  // History (optional, capped to most recent maxHist)
  if (includeHistory) {
    const entries = (state.history || []).slice(0, maxHist);
    w.u8(entries.length);
    for (const h of entries) {
      const actCode = HIST_ACTION_TO_CODE[h.action] ?? HIST_ACTION_TO_CODE.other;
      const hasPts = Number.isFinite(h.delta) && h.delta !== 0;
      const hasNote = Boolean(
        h.note &&
        (
          h.action === "manual_pts" ||
          h.action === "manual_effect" ||
          h.action === "manual_card" ||
          h.action === "deck_switch" ||
          h.action === "challenge" ||
          h.action === "other" ||
          h.forceNote
        )
      );
      const hasCard = Boolean(h.cardId);
      const pack =
        (actCode & 0x0f) |
        (hasPts ? 0x10 : 0) |
        (hasNote ? 0x20 : 0) |
        (hasCard ? 0x40 : 0);
      w.u8(pack);

      const agoSec = Math.max(0, Math.min(65535, Math.floor((nowMs - (h.ts || nowMs)) / 1000)));
      w.u16(agoSec);

      if (hasCard) {
        const card = cardMaps.byId.get(h.cardId);
        if (card && card.code <= 254) {
          w.u8(card.code);
        } else {
          w.u8(255);
          w.str(h.cardId, 60);
        }
      }
      if (hasPts) w.i16(Math.round(h.delta * 100));
      if (hasNote) w.str(h.note, 180);
    }
  }

  const payload = w.bytes();
  const sum = crc16(payload);
  const full = new Uint8Array(payload.length + 2);
  full.set(payload, 0);
  full[payload.length] = (sum >>> 8) & 0xff;
  full[payload.length + 1] = sum & 0xff;

  return groupSaveCode(encodeBase32(full), 4);
}

export function decodeSaveState(codeString, cardMaps) {
  const bytes = decodeBase32(codeString);
  if (bytes.length < 14) {
    throw new Error("Save code is too short or corrupted.");
  }

  const payload = bytes.slice(0, bytes.length - 2);
  const storedCrc = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
  const calcCrc = crc16(payload);
  if (storedCrc !== calcCrc) {
    throw new Error("Save code checksum mismatch — check for typos.");
  }

  const r = new ByteReader(payload);
  const version = r.u8();
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported save code version: ${version}.`);
  }
  const flags = r.u8();
  const hasHistory = (flags & 0x01) !== 0;
  const isLegacyDeck = version >= 2 ? (flags & 0x02) !== 0 : null;
  const hasLastCard = version >= 2 && (flags & 0x04) !== 0;

  const points = r.i32() / 100;
  const anchorSec = r.u32();
  const nowMs = Date.now();
  const challengesCompleted = r.u16();
  const permHandBonus = r.i8();

  let lastPlayedCard = null;
  if (hasLastCard) {
    const code = r.u8();
    const card = code === 255 ? null : cardMaps.byCode.get(code);
    const label = code === 255 ? r.str() : (card ? card.name : `Card #${code}`);
    const pts = r.i16() / 100;
    lastPlayedCard = {
      cardId: card ? card.id : "",
      name: label,
      points: pts
    };
  }

  const missingCards = new Set();

  const handLen = r.u8();
  const hand = [];
  for (let i = 0; i < handLen; i++) {
    const code = r.u8();
    let cardId;
    if (code === 255) {
      cardId = r.str();
    } else {
      const card = cardMaps.byCode.get(code);
      cardId = card ? card.id : null;
      if (!card) missingCards.add(`#${code}`);
    }
    if (cardId) {
      hand.push({
        instanceId: `ld_${i}_${Date.now().toString(36)}`,
        cardId,
        addedAt: nowMs
      });
    }
  }

  const effLen = r.u8();
  const effects = [];
  for (let i = 0; i < effLen; i++) {
    const typeCode = r.u8();
    const efFlags = r.u8();
    const srcCode = r.u8();
    const sourceCardId = srcCode === 255 ? r.str() : (cardMaps.byCode.get(srcCode)?.id || "");
    const value = r.i16() / 100;
    const secondaryValue = (efFlags & 0x08) ? r.i8() : null;
    const elapsedSec = Math.max(0, Math.floor(nowMs / 1000) - anchorSec);
    let expiresAt = null;
    if (efFlags & 0x01) {
      const remSec = r.u16();
      expiresAt = nowMs + (remSec - elapsedSec) * 1000;
    }
    const charges = (efFlags & 0x02) ? r.u8() : null;
    const note = (efFlags & 0x20) ? r.str() : "";
    const type = CODE_TO_EFFECT_TYPE[typeCode];
    if (!type) continue;
    const card = cardMaps.byId.get(sourceCardId);
    const polarity = (efFlags & 0x10) ? "pending" : ((efFlags & 0x04) ? "bad" : "good");
    effects.push({
      id: `ef_ld_${i}_${Math.random().toString(36).slice(2, 6)}`,
      sourceCardId,
      name: card ? card.name : type,
      type,
      // Preserve exact chronological stacking order via monotonic offset
      createdAt: anchorSec * 1000 + i,
      seq: i + 1,
      expiresAt,
      charges,
      value,
      secondaryValue,
      note,
      polarity
    });
  }

  const history = [];
  if (hasHistory) {
    const hLen = r.u8();
    for (let i = 0; i < hLen; i++) {
      const pack = r.u8();
      const actCode = pack & 0x0f;
      const hasPts = (pack & 0x10) !== 0;
      const hasNote = (pack & 0x20) !== 0;
      const hasCard = (pack & 0x40) !== 0;
      const agoSec = r.u16();
      let cardId = null;
      if (hasCard) {
        const cCode = r.u8();
        cardId = cCode === 255 ? r.str() : (cardMaps.byCode.get(cCode)?.id || null);
      }
      const delta = hasPts ? r.i16() / 100 : 0;
      const note = hasNote ? r.str() : "";
      const card = cardId ? cardMaps.byId.get(cardId) : null;
      const action = HIST_ACTIONS[actCode] || "other";
      const fallbackTitles = {
        manual_pts: "Manual Adjustment",
        manual_effect: "Manual Effect",
        manual_card: "Manual Card",
        deck_switch: "Deck Switched",
        challenge: "Challenge Completed",
        payoff: "Paid Off Penalty"
      };
      history.push({
        id: `h_ld_${i}_${Math.random().toString(36).slice(2, 6)}`,
        ts: anchorSec * 1000 - agoSec * 1000,
        action,
        cardId,
        title: card ? card.name : (fallbackTitles[action] || "Event"),
        delta,
        note
      });
    }
  }

  return {
    state: {
      schemaVersion: 2,
      points,
      permHandBonus,
      challengesCompleted,
      effectSeq: effects.length,
      lastPlayedCard,
      hand,
      effects: sortEffectsChronologically(effects.filter((e) => e.expiresAt == null || e.expiresAt > nowMs)),
      history
    },
    version,
    isLegacyDeck,
    hasHistory,
    missingCards: Array.from(missingCards)
  };
}
